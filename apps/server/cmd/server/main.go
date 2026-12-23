// Command schoty is the Schoty server and admin CLI.
//
//	schoty [serve]        run migrations (when an owner role is configured) and serve HTTP
//	schoty migrate        apply migrations and exit
//	schoty backup-worker  run queued and scheduled backups with the owner role (ADR 0069)
//	schoty config check   validate configuration and print a redacted view
//	schoty admin setup-token  print a one-time token (1 h) for creating the first administrator
//	schoty admin reset-password <email>  sign the account out and print a one-time reset token (ADR 0134)
//	schoty admin backup ...   create, list, verify, or restore archives (see backup.go)
//	schoty admin upgrade check  report whether this binary can upgrade the database (read-only)
//	schoty admin migrate-atlas  one-time rename of a database created by an Atlas build (v0.1.0 tag)
//	schoty healthcheck    probe the local readiness endpoint (container HEALTHCHECK)
package main

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"slices"
	"strings"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/riverqueue/river"
	"schoty/internal/ai"
	"schoty/internal/attachment"
	"schoty/internal/backup"
	"schoty/internal/config"
	"schoty/internal/db"
	"schoty/internal/git"
	"schoty/internal/httpserver"
	"schoty/internal/identity"
	"schoty/internal/mail"
	"schoty/internal/outbox"
	"schoty/internal/plugin"
	"schoty/internal/push"
	"schoty/internal/realtime"
	"schoty/internal/tenancy"
	"schoty/internal/web"
)

var version = "dev"

const usage = `usage: schoty [command]
  serve                 run migrations (when an owner role is configured) and serve HTTP (the default)
  migrate               apply migrations and exit
  backup-worker         run queued and scheduled backups with the owner role (ADR 0069)
  config check          validate configuration and print a redacted view
  admin setup-token     print a one-time token (1 h) for creating the first administrator
  admin reset-password <email>  sign the account out and print a one-time password reset token (24 h, audited)
  admin backup ...      create, list, verify, or restore archives (schoty admin backup --help)
  admin upgrade check   report whether this binary can upgrade the database (read-only)
  admin migrate-atlas   one-time rename of a database created by an Atlas build
  healthcheck           probe the local readiness endpoint
Configuration comes from SCHOTY_* environment variables; see docs/INSTALL.md.`

// commands take no arguments beyond their name; "admin backup" parses its own.
var commands = map[string]bool{"serve": true, "migrate": true, "backup-worker": true, "config check": true,
	"admin setup-token": true, "admin upgrade check": true, "admin migrate-atlas": true, "healthcheck": true}

func isHelp(arg string) bool {
	return arg == "-h" || arg == "-help" || arg == "--help" || arg == "help"
}

// parseCommand splits the arguments into a command and the rest. Help prints usage and
// exits 0; an unknown command, flag, or argument exits 2. Both happen before configuration
// is read or anything runs (A01-6).
func parseCommand(args []string) (string, []string, int, string) {
	if len(args) == 0 {
		return "serve", nil, -1, ""
	}
	if isHelp(args[0]) {
		return "", nil, 0, usage
	}
	words := 1
	switch args[0] {
	case "config", "admin":
		words = 2
		if len(args) > 1 && args[1] == "upgrade" {
			words = 3
		}
	}
	if len(args) < words || slices.ContainsFunc(args[1:words], isHelp) {
		if len(args) > 1 && isHelp(args[1]) {
			return "", nil, 0, usage
		}
		return "", nil, 2, usage
	}
	cmd, rest := strings.Join(args[:words], " "), args[words:]
	switch {
	case cmd == "admin backup":
		return cmd, rest, -1, ""
	case cmd == "admin reset-password" && slices.ContainsFunc(rest, isHelp):
		return "", nil, 0, commandUsage(cmd)
	case cmd == "admin reset-password" && (len(rest) != 1 || strings.HasPrefix(rest[0], "-")):
		return "", nil, 2, "schoty admin reset-password takes one argument, the account's email\n" + commandUsage(cmd)
	case cmd == "admin reset-password":
		return cmd, rest, -1, ""
	case !commands[cmd]:
		return "", nil, 2, fmt.Sprintf("unknown command %q\n%s", cmd, usage)
	case slices.ContainsFunc(rest, isHelp):
		return "", nil, 0, commandUsage(cmd)
	case len(rest) > 0:
		return "", nil, 2, fmt.Sprintf("schoty %s takes no arguments or flags, got %q\n%s", cmd, rest[0], commandUsage(cmd))
	}
	return cmd, nil, -1, ""
}

// commandUsage is the usage of one command, from its line in usage.
func commandUsage(cmd string) string {
	for line := range strings.Lines(usage) {
		if what, ok := strings.CutPrefix(line, "  "+cmd+" "); ok {
			return "usage: schoty " + cmd + "\n  " + strings.TrimSpace(what)
		}
	}
	return usage
}

// exitWith prints text, to stdout for help (code 0) and to stderr otherwise, and exits.
func exitWith(code int, text string) {
	out := os.Stdout
	if code != 0 {
		out = os.Stderr
	}
	fmt.Fprintln(out, text)
	os.Exit(code)
}

func main() {
	cmd, args, code, text := parseCommand(os.Args[1:])
	if code >= 0 {
		exitWith(code, text)
	}
	var backupArgs *backupArgs
	if cmd == "admin backup" {
		var err error
		if backupArgs, err = parseBackupArgs(args, os.Stdout); errors.Is(err, flag.ErrHelp) {
			os.Exit(0)
		} else if err != nil {
			exitWith(2, err.Error())
		}
	}
	if cmd == "healthcheck" {
		os.Exit(healthcheck())
	}
	cfg, err := config.Load(os.Getenv)
	if err != nil {
		fmt.Fprintf(os.Stderr, "invalid configuration:\n%v\n", err)
		os.Exit(2)
	}
	logOut := os.Stderr // admin commands keep stdout for their result
	if cmd == "serve" || cmd == "backup-worker" {
		logOut = os.Stdout
	}
	log := slog.New(slog.NewJSONHandler(logOut, &slog.HandlerOptions{Level: cfg.LogLevel}))
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	switch cmd {
	case "config check":
		_ = json.NewEncoder(os.Stdout).Encode(cfg.Redacted())
	case "migrate":
		err = migrate(ctx, cfg, log)
	case "backup-worker":
		err = backupWorker(ctx, cfg, log)
	case "admin setup-token":
		err = setupToken(ctx, cfg)
	case "admin reset-password":
		err = resetPassword(ctx, cfg, args[0])
	case "admin backup":
		err = backupCommand(ctx, cfg, log, backupArgs, os.Stdout)
	case "admin migrate-atlas":
		err = migrateAtlas(ctx, cfg)
	case "admin upgrade check":
		err = upgradeCheck(ctx, cfg)
	case "serve":
		err = serve(ctx, cfg, log)
	default:
		fmt.Fprintf(os.Stderr, "unknown command %q\n", cmd)
		os.Exit(2)
	}
	if err != nil {
		log.Error("exit", "cmd", cmd, "err", err)
		os.Exit(1)
	}
}

func migrate(ctx context.Context, cfg *config.Config, log *slog.Logger) error {
	if cfg.DB.OwnerUser == "" {
		return errors.New("SCHOTY_DB_OWNER_USER is not set; migrations need the owner role")
	}
	owner, err := db.Connect(ctx, cfg.DB.Host, cfg.DB.Port, cfg.DB.Name, cfg.DB.SSLMode, cfg.DB.OwnerUser, cfg.DB.OwnerPassword, 2)
	if err != nil {
		return err
	}
	defer owner.Close()
	if err := waitFor(ctx, owner.Ping); err != nil {
		return fmt.Errorf("database unreachable: %w", err)
	}
	if err := db.Migrate(ctx, owner); err != nil {
		return err
	}
	if err := db.SetAppRolePassword(ctx, owner, cfg.DB.AppUser, cfg.DB.AppPassword); err != nil {
		return fmt.Errorf("configure app role: %w", err)
	}
	log.Info("migrations applied", "version", db.LatestVersion())
	return nil
}

// setupToken prints a one-time bootstrap token. Running it requires the server's
// configuration and database access, which is the bootstrap trust anchor.
func setupToken(ctx context.Context, cfg *config.Config) error {
	pool, err := db.Connect(ctx, cfg.DB.Host, cfg.DB.Port, cfg.DB.Name, cfg.DB.SSLMode, cfg.DB.AppUser, cfg.DB.AppPassword, 1)
	if err != nil {
		return err
	}
	defer pool.Close()
	tok, err := identity.New(pool).CreateSetupToken(ctx)
	if err != nil {
		return err
	}
	fmt.Printf("Setup token (valid 1 hour, single use):\n%s\nOpen %s/setup and paste it.\n", tok, cfg.BaseURL)
	return nil
}

// resetPassword is the way back in when no administrator can sign in (ADR 0134): whoever runs
// commands on the host already holds the database credentials, so this adds no new authority.
func resetPassword(ctx context.Context, cfg *config.Config, email string) error {
	pool, err := db.Connect(ctx, cfg.DB.Host, cfg.DB.Port, cfg.DB.Name, cfg.DB.SSLMode, cfg.DB.AppUser, cfg.DB.AppPassword, 1)
	if err != nil {
		return err
	}
	defer pool.Close()
	tok, exp, err := identity.New(pool).HostPasswordReset(ctx, identity.Meta{}, email)
	if errors.Is(err, identity.ErrNotFound) {
		return fmt.Errorf("no person account with the email %q", email)
	} else if err != nil {
		return err
	}
	fmt.Printf("%s is signed out of every session.\nOne-time password reset token (single use, valid until %s):\n%s\nOpen %s/reset, paste the token and choose a new password.\n",
		email, exp.UTC().Format("2006-01-02 15:04 UTC"), tok, cfg.BaseURL)
	return nil
}

func serve(ctx context.Context, cfg *config.Config, log *slog.Logger) error {
	if cfg.DB.OwnerUser != "" {
		if err := migrate(ctx, cfg, log); err != nil {
			return err
		}
	}
	pool, err := db.Connect(ctx, cfg.DB.Host, cfg.DB.Port, cfg.DB.Name, cfg.DB.SSLMode, cfg.DB.AppUser, cfg.DB.AppPassword, cfg.DB.MaxConns)
	if err != nil {
		return err
	}
	defer pool.Close()
	if err := waitFor(ctx, pool.Ping); err != nil {
		return fmt.Errorf("database unreachable as %s (migrations set its password: run `schoty migrate`, in Compose the migrate service): %w", cfg.DB.AppUser, err)
	}
	if err := requireSchema(ctx, pool); err != nil {
		return err
	}
	storage, err := attachment.Open(cfg.AttachmentRoot, cfg.AttachmentMaxBytes, cfg.AttachmentQuotaBytes)
	if err != nil {
		return fmt.Errorf("open attachment storage: %w", err)
	}
	defer storage.Close()
	hub := realtime.NewHub(60 * time.Second)
	go hub.Run(ctx)
	backups, err := backupAdmin(ctx, cfg, pool, log)
	if err != nil {
		return err
	}
	if cfg.DB.OwnerUser != "" && cfg.Backup.Runner == "worker" {
		log.Warn("this server holds the owner role (SCHOTY_DB_OWNER_USER) although a backup worker runs backups; " +
			"run migrations separately and remove it from the server (ADR 0069)")
	}
	if backups.Job != nil {
		defer backups.Job.Source.Owner.Close()
		tidyBackups(ctx, backups.Job, log)
	}
	warnOIDCUnconfigured(ctx, cfg, pool, log)
	var gitConfig *tenancy.GitConfig
	if len(cfg.MasterKey) == 32 {
		gitConfig = &tenancy.GitConfig{MasterKey: cfg.MasterKey, HTTP: git.HTTPClient(cfg.GitPrivateHosts, cfg.GitRoots),
			WebhookHTTP: git.HTTPClient(nil, cfg.GitRoots)}
	}
	var aiConfig *tenancy.AIConfig
	if len(cfg.MasterKey) == 32 {
		aiConfig = &tenancy.AIConfig{MasterKey: cfg.MasterKey, HTTP: ai.HTTPClient(cfg.AIPrivateHosts, cfg.GitRoots), PrivateHosts: cfg.AIPrivateHosts}
	}
	var plugins *tenancy.PluginConfig
	if len(cfg.MasterKey) == 32 {
		plugins = &tenancy.PluginConfig{MasterKey: cfg.MasterKey, HTTP: plugin.HTTPClient(cfg.PluginPrivateHosts, cfg.GitRoots), PrivateHosts: cfg.PluginPrivateHosts}
	}
	var mailer tenancy.Mailer
	if cfg.SMTP.Enabled() {
		sender, err := mail.New(cfg.SMTP.URL, cfg.SMTP.Password, cfg.SMTP.From)
		if err != nil {
			return err
		}
		mailer = sender
	}
	var pusher *push.Sender
	if cfg.APNs.Enabled() {
		pusher = push.New(cfg.APNs.Key, cfg.APNs.KeyID, cfg.APNs.TeamID, cfg.APNs.Topics)
	}
	queue, err := outbox.NewNotifyingQueue(pool, log, hub.Notify, func(rc *river.Config) {
		storage.Register(pool, rc)
		jobs := tenancy.NewWithAttachments(pool, storage)
		if mailer != nil {
			jobs.EnableEmail(mailer, cfg.BaseURL)
			jobs.RegisterNotificationEmail(rc)
		}
		if pusher != nil {
			jobs.EnablePush(pusher)
		}
		jobs.RegisterPush(rc) // without push, cancels leftover push jobs
		if plugins != nil {
			jobs.EnablePlugins(*plugins)
		}
		jobs.RegisterPlugins(rc) // without a master key, cancels leftover webhook jobs
		jobs.RegisterRecurrences(rc)
		jobs.RegisterAIReconciliation(rc)
		jobs.RegisterImportCleanup(rc)
		jobs.RegisterAgentReaper(rc)
		auto := tenancy.NewWithAttachments(pool, storage)
		if mailer != nil {
			auto.EnableEmail(mailer, cfg.BaseURL)
		}
		if pusher != nil {
			auto.EnablePush(pusher)
		}
		if gitConfig != nil {
			auto.EnableGit(*gitConfig)
		}
		auto.SetBaseURL(cfg.BaseURL)
		auto.RegisterAutomation(rc)
		if gitConfig != nil {
			poller := tenancy.NewWithAttachments(pool, storage)
			poller.EnableGit(*gitConfig)
			if pusher != nil {
				poller.EnablePush(pusher)
			}
			poller.RegisterGitPolling(rc)
		}
		if backups.Job != nil {
			(&backup.Scheduler{Admin: backups}).Register(rc)
		}
	})
	if err != nil {
		return fmt.Errorf("configure outbox queue: %w", err)
	}
	if err := queue.Start(ctx); err != nil {
		return fmt.Errorf("start outbox queue: %w", err)
	}
	defer func() {
		stopCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := queue.Stop(stopCtx); err != nil {
			log.Error("outbox queue shutdown", "err", err)
		}
	}()

	shutdown, endStreams := context.WithCancel(context.Background())
	defer endStreams()
	srv := &http.Server{
		Addr: cfg.Listen,
		Handler: httpserver.New(httpserver.Deps{Log: log, Pool: pool, Version: version, MetricsToken: cfg.MetricsToken, Web: web.FS(), Attachments: storage, Backups: backups, Git: gitConfig, AI: aiConfig, Plugins: plugins,
			Identity: identity.New(pool, identity.WithMasterKey(cfg.MasterKey), identity.WithWebAuthn(cfg.BaseURL), identity.WithStarter(cfg.SeedStarter),
				identity.WithOIDC(identity.OIDCConfig{Issuer: cfg.OIDC.Issuer, ClientID: cfg.OIDC.ClientID, ClientSecret: cfg.OIDC.ClientSecret,
					UserGroup: cfg.OIDC.UserGroup, AdminGroup: cfg.OIDC.AdminGroup, GroupsClaim: cfg.OIDC.GroupsClaim,
					RedirectURL: cfg.BaseURL.String() + "/api/v2/auth/oidc/callback"})),
			OIDCName: cfg.OIDC.DisplayName, Hub: hub, Mail: mailer, Push: pusher, PublicBoards: cfg.PublicBoards, SeedUI: cfg.SeedUI, ImportMaxBytes: cfg.ImportMaxBytes,
			AgentHeartbeat: cfg.AgentHeartbeat, AgentLease: cfg.AgentLease, Shutdown: shutdown, Sec: httpserver.Security{BaseURL: cfg.BaseURL, TrustedProxies: cfg.TrustedProxies}}),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       60 * time.Second,
		IdleTimeout:       120 * time.Second,
		MaxHeaderBytes:    64 << 10,
		TLSConfig:         &tls.Config{MinVersion: tls.VersionTLS12},
	}
	srv.RegisterOnShutdown(endStreams)
	errc := make(chan error, 1)
	go func() {
		log.Info("listening", "addr", cfg.Listen, "tls", cfg.TLSCertFile != "", "base_url", cfg.BaseURL.String(), "version", version)
		if cfg.TLSCertFile != "" {
			errc <- srv.ListenAndServeTLS(cfg.TLSCertFile, cfg.TLSKeyFile)
		} else {
			errc <- srv.ListenAndServe()
		}
	}()
	select {
	case err := <-errc:
		return err
	case <-ctx.Done():
	}
	log.Info("shutting down")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	return srv.Shutdown(shutdownCtx)
}

// requireSchema refuses a database this binary has not migrated.
func requireSchema(ctx context.Context, pool *pgxpool.Pool) error {
	state, err := db.ReadSchema(ctx, pool)
	if err != nil {
		return err
	}
	if err := db.CheckUpgrade(state, db.Known(), db.MinimumVersion); err != nil {
		return err
	}
	if v := state.Current(); v != db.LatestVersion() {
		return fmt.Errorf("schema version %d, binary expects %d: run `schoty migrate` (in Compose: `docker compose up migrate`)", v, db.LatestVersion())
	}
	return nil
}

// waitFor retries a check until it succeeds, the context ends, or 60s pass.
func waitFor(ctx context.Context, check func(context.Context) error) error {
	ctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	for {
		err := check(ctx)
		if err == nil {
			return nil
		}
		select {
		case <-ctx.Done():
			return err
		case <-time.After(time.Second):
		}
	}
}

// healthcheck probes readiness on loopback; used by the distroless image (no curl).
func healthcheck() int {
	_, port, _ := splitHostPort(os.Getenv("SCHOTY_LISTEN"))
	if port == "" {
		port = "8080"
	}
	scheme := "http"
	client := &http.Client{Timeout: 3 * time.Second}
	if certFile := os.Getenv("SCHOTY_TLS_CERT_FILE"); certFile != "" {
		// Loopback probe of our own listener: trust exactly our certificate and verify it
		// against the public hostname (full verification, no skip).
		pem, err := os.ReadFile(certFile)
		base, perr := url.Parse(os.Getenv("SCHOTY_BASE_URL"))
		roots := x509.NewCertPool()
		if err != nil || perr != nil || !roots.AppendCertsFromPEM(pem) {
			fmt.Fprintln(os.Stderr, "healthcheck: cannot load certificate or base URL")
			return 1
		}
		scheme = "https"
		client.Transport = &http.Transport{TLSClientConfig: &tls.Config{RootCAs: roots, ServerName: base.Hostname(), MinVersion: tls.VersionTLS12}}
	}
	resp, err := client.Get(scheme + "://127.0.0.1:" + port + "/api/v2/ready")
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		fmt.Fprintln(os.Stderr, "not ready:", resp.Status)
		return 1
	}
	return 0
}

func splitHostPort(addr string) (string, string, error) {
	for i := len(addr) - 1; i >= 0; i-- {
		if addr[i] == ':' {
			return addr[:i], addr[i+1:], nil
		}
	}
	return addr, "", nil
}

// warnOIDCUnconfigured logs when accounts are linked to an identity provider but single
// sign-on is not configured, as after moving to a compose.yaml without the OIDC settings
// (A13-3): those people cannot use **Continue with** until the settings are back.
func warnOIDCUnconfigured(ctx context.Context, cfg *config.Config, pool *pgxpool.Pool, log *slog.Logger) {
	if cfg.OIDC.Enabled() {
		return
	}
	var linked int64
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM oidc_identities`).Scan(&linked); err != nil || linked == 0 {
		return
	}
	log.Warn("single sign-on is not configured (SCHOTY_OIDC_ISSUER is unset), but accounts are linked to an identity provider; "+
		"they can sign in only with a password or passkey until the SCHOTY_OIDC_* settings are restored (docs/INSTALL.md, Upgrades)",
		"linked_accounts", linked)
}

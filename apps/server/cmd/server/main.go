// Command atlas is the Atlas server and admin CLI.
//
//	atlas [serve]        run migrations (when an owner role is configured) and serve HTTP
//	atlas migrate        apply migrations and exit
//	atlas config check   validate configuration and print a redacted view
//	atlas healthcheck    probe the local readiness endpoint (container HEALTHCHECK)
package main

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"syscall"
	"time"

	"atlas/internal/config"
	"atlas/internal/db"
	"atlas/internal/httpserver"
	"atlas/internal/web"
)

var version = "dev"

func main() {
	cmd := "serve"
	if len(os.Args) > 1 {
		cmd = os.Args[1]
		if len(os.Args) > 2 {
			cmd += " " + os.Args[2]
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
	log := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: cfg.LogLevel}))
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	switch cmd {
	case "config check":
		_ = json.NewEncoder(os.Stdout).Encode(cfg.Redacted())
	case "migrate":
		err = migrate(ctx, cfg, log)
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
		return errors.New("ATLAS_DB_OWNER_USER is not set; migrations need the owner role")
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

func serve(ctx context.Context, cfg *config.Config, log *slog.Logger) error {
	if cfg.DB.OwnerUser != "" {
		if err := migrate(ctx, cfg, log); err != nil {
			return err
		}
	}
	pool, err := db.Connect(ctx, cfg.DB.Host, cfg.DB.Port, cfg.DB.Name, cfg.DB.SSLMode, cfg.DB.AppUser, cfg.DB.AppPassword, 0)
	if err != nil {
		return err
	}
	defer pool.Close()
	if err := waitFor(ctx, pool.Ping); err != nil {
		return fmt.Errorf("database unreachable as %s: %w", cfg.DB.AppUser, err)
	}
	if v, err := db.SchemaVersion(ctx, pool); err != nil || v != db.LatestVersion() {
		return fmt.Errorf("schema version %d, binary expects %d: run `atlas migrate` (err: %v)", v, db.LatestVersion(), err)
	}
	srv := &http.Server{
		Addr:              cfg.Listen,
		Handler:           httpserver.New(httpserver.Deps{Log: log, Pool: pool, Version: version, MetricsToken: cfg.MetricsToken, Web: web.FS()}),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       60 * time.Second,
		IdleTimeout:       120 * time.Second,
		MaxHeaderBytes:    64 << 10,
		TLSConfig:         &tls.Config{MinVersion: tls.VersionTLS12},
	}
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
	_, port, _ := splitHostPort(os.Getenv("ATLAS_LISTEN"))
	if port == "" {
		port = "8080"
	}
	scheme := "http"
	client := &http.Client{Timeout: 3 * time.Second}
	if certFile := os.Getenv("ATLAS_TLS_CERT_FILE"); certFile != "" {
		// Loopback probe of our own listener: trust exactly our certificate and verify it
		// against the public hostname (full verification, no skip).
		pem, err := os.ReadFile(certFile)
		base, perr := url.Parse(os.Getenv("ATLAS_BASE_URL"))
		roots := x509.NewCertPool()
		if err != nil || perr != nil || !roots.AppendCertsFromPEM(pem) {
			fmt.Fprintln(os.Stderr, "healthcheck: cannot load certificate or base URL")
			return 1
		}
		scheme = "https"
		client.Transport = &http.Transport{TLSClientConfig: &tls.Config{RootCAs: roots, ServerName: base.Hostname(), MinVersion: tls.VersionTLS12}}
	}
	resp, err := client.Get(scheme + "://127.0.0.1:" + port + "/api/v1/ready")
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

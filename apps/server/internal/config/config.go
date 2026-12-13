// Package config loads and validates runtime configuration from the environment.
// Secrets are read from files (`*_FILE`) and never accepted inline, logged or printed.
package config

import (
	"crypto/ecdsa"
	"crypto/x509"
	"encoding/base64"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/netip"
	"net/url"
	"os"
	"regexp"
	"schoty/internal/git"
	"strconv"
	"strings"
	"time"

	"schoty/internal/mail"
	"schoty/internal/push"

	"filippo.io/age"
)

type Config struct {
	BaseURL        *url.URL
	Listen         string
	TLSCertFile    string
	TLSKeyFile     string
	TrustedProxies []netip.Prefix
	LogLevel       slog.Level

	DB                                       DB
	AttachmentRoot                           string
	AttachmentMaxBytes, AttachmentQuotaBytes int64
	ImportMaxBytes                           int64 // largest workspace archive accepted for import

	Backup Backup

	MasterKey []byte // 32 bytes; encrypts stored integration secrets (P1-2+)
	// GitPrivateHosts may resolve to private or loopback addresses (GitHub Enterprise
	// Server on the LAN). Every other Git host must be public (SSRF policy, ADR 0006).
	GitPrivateHosts []string
	// GitRoots trusts system roots plus SCHOTY_GIT_CA_FILE (a PEM bundle) for Git hosts
	// behind a private certificate authority; nil means system roots only.
	GitRoots *x509.CertPool
	// AIPrivateHosts are model provider hosts (Ollama on the LAN) that may use plain http
	// and resolve to private or loopback addresses (SCHOTY_AI_PRIVATE_HOSTS, ADR 0045).
	// Every other provider must be https on a public address; GitRoots applies.
	AIPrivateHosts []string
	// PluginPrivateHosts are plugin endpoint hosts that may resolve to private or loopback
	// addresses (SCHOTY_PLUGIN_PRIVATE_HOSTS, V6-2, ADR 0053); still https only.
	PluginPrivateHosts []string
	// AgentHeartbeat and AgentLease time the agent protocol (V4-3, ADR 0046):
	// SCHOTY_AGENT_HEARTBEAT_SECONDS (default 60) and SCHOTY_AGENT_LEASE_SECONDS (default 180).
	AgentHeartbeat, AgentLease time.Duration
	gitCAFile                  string
	OIDC                       OIDC   // optional single external identity provider
	SMTP                       SMTP   // optional notification email
	APNs                       APNs   // optional direct push (V5-3, ADR 0051)
	MetricsToken               string // bearer token for /metrics; empty disables the endpoint
	// PublicBoards allows anonymous public boards (SCHOTY_PUBLIC_BOARDS, default false; V6-1, ADR 0052).
	PublicBoards bool
	// SeedStarter makes first-time setup also create the Workspace workspace and its Starter project
	// (SCHOTY_SEED_STARTER, default false: a new instance starts with no workspaces or projects).
	SeedStarter bool
	// SeedUI serves the /seed page, which fills a workspace with demo data through the normal API as the signed-in
	// user (SCHOTY_SEED_UI, default false: /seed is not found; ADR 0090). For dev and demo instances only.
	SeedUI bool
}

// OIDC configures one optional OpenID Connect provider (e.g. Authentik). Discovery and
// token requests go only to Issuer; private-network issuers are allowed because the
// administrator configured them explicitly (docs/03 SSRF policy).
type OIDC struct {
	Issuer, ClientID, ClientSecret, DisplayName string
	// UserGroup, when set, is the group a person must have (GroupsClaim) to sign in or be
	// provisioned through single sign-on. AdminGroup members are instance administrators,
	// synced at each single sign-on (SCHOTY_OIDC_USER_GROUP, SCHOTY_OIDC_ADMIN_GROUP).
	UserGroup, AdminGroup, GroupsClaim string
}

func (o OIDC) Enabled() bool { return o.Issuer != "" }

// SMTP configures notification email: smtps:// (implicit TLS) or smtp:// (STARTTLS;
// plain only to a loopback relay). The password is read from a secret file.
type SMTP struct {
	URL, Password, From string
}

func (s SMTP) Enabled() bool { return s.URL != "" }

// APNs configures direct push with a token-based (.p8) key: SCHOTY_APNS_KEY_FILE,
// SCHOTY_APNS_KEY_ID, SCHOTY_APNS_TEAM_ID and SCHOTY_APNS_TOPICS (the app bundle IDs
// devices may register for), all or none.
type APNs struct {
	Key           *ecdsa.PrivateKey
	KeyID, TeamID string
	Topics        []string
}

func (a APNs) Enabled() bool { return a.Key != nil }

// Backup configures archives (docs/09). Target is a directory or s3://bucket/prefix.
// Recipients are public age keys; the matching identities never live on the server.
// Runner is "serve" (default: the server runs backups with the owner role) or "worker"
// (`schoty backup-worker` runs them and the server only queues; ADR 0069).
type Backup struct {
	Target                  string
	Runner                  string
	Daily                   bool
	Hour, Minute            int
	KeepDaily, KeepWeekly   int
	Recipients              []age.Recipient
	S3Endpoint, S3Region    string
	S3AccessKeyID, S3Secret string
}

// StoreComplete reports a setting missing to open the target, which Load does not require
// of a server with SCHOTY_BACKUP_RUNNER=worker; the backup worker checks it.
func (b Backup) StoreComplete() error {
	switch {
	case b.Target == "":
		return errors.New("SCHOTY_BACKUP_TARGET is not set")
	case strings.HasPrefix(b.Target, "s3://") && (b.S3Endpoint == "" || b.S3AccessKeyID == "" || b.S3Secret == ""):
		return errors.New("s3:// targets need SCHOTY_BACKUP_S3_ENDPOINT, SCHOTY_BACKUP_S3_ACCESS_KEY_ID and SCHOTY_BACKUP_S3_SECRET_KEY_FILE")
	}
	return nil
}

type DB struct {
	Host, Port, Name, SSLMode string
	AppUser, AppPassword      string
	OwnerUser, OwnerPassword  string // migrations only; empty disables migrate-on-start
	// MaxConns sizes the server's app-role pool (SCHOTY_DB_MAX_CONNS, default 50): the
	// background workers (26, each holding at most one connection) plus room for requests.
	MaxConns int32
}

// Getenv is replaceable in tests.
type Getenv func(string) string

// Load reads configuration; every problem is reported at once.
func Load(env Getenv) (*Config, error) {
	var errs []error
	bad := func(name, why string) { errs = append(errs, fmt.Errorf("%s: %s", name, why)) }
	get := func(name, def string) string {
		if v := strings.TrimSpace(env(name)); v != "" {
			return v
		}
		return def
	}
	secret := func(name string, required bool) string {
		if env(strings.TrimSuffix(name, "_FILE")) != "" {
			bad(strings.TrimSuffix(name, "_FILE"), "secrets are only accepted via "+name)
		}
		path := get(name, "")
		if path == "" {
			if required {
				bad(name, "required")
			}
			return ""
		}
		b, err := os.ReadFile(path)
		if err != nil {
			bad(name, "cannot read file")
			return ""
		}
		v := strings.TrimSpace(string(b))
		if v == "" {
			bad(name, "file is empty")
		}
		return v
	}

	c := &Config{Listen: get("SCHOTY_LISTEN", ":8080")}

	if raw := get("SCHOTY_BASE_URL", ""); raw == "" {
		bad("SCHOTY_BASE_URL", "required (external URL users and the app use, e.g. https://schoty.example.lan)")
	} else if u, err := url.Parse(raw); err != nil || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		bad("SCHOTY_BASE_URL", "must be an absolute URL without credentials, query or fragment")
	} else if u.Scheme != "https" && !(u.Scheme == "http" && isLoopback(u.Hostname())) {
		bad("SCHOTY_BASE_URL", "must be https (plain http only for loopback development)")
	} else {
		u.Path = strings.TrimSuffix(u.Path, "/")
		c.BaseURL = u
	}
	if _, _, err := net.SplitHostPort(c.Listen); err != nil {
		bad("SCHOTY_LISTEN", "must be host:port")
	}

	c.TLSCertFile, c.TLSKeyFile = get("SCHOTY_TLS_CERT_FILE", ""), get("SCHOTY_TLS_KEY_FILE", "")
	if (c.TLSCertFile == "") != (c.TLSKeyFile == "") {
		bad("SCHOTY_TLS_CERT_FILE/SCHOTY_TLS_KEY_FILE", "set both or neither")
	}

	for _, p := range strings.Split(get("SCHOTY_TRUSTED_PROXIES", ""), ",") {
		if p = strings.TrimSpace(p); p == "" {
			continue
		}
		prefix, err := netip.ParsePrefix(p)
		if err != nil {
			bad("SCHOTY_TRUSTED_PROXIES", "invalid CIDR "+strconv.Quote(p))
			continue
		}
		c.TrustedProxies = append(c.TrustedProxies, prefix)
	}

	c.SMTP = SMTP{URL: get("SCHOTY_SMTP_URL", ""), From: get("SCHOTY_SMTP_FROM", ""), Password: secret("SCHOTY_SMTP_PASSWORD_FILE", false)}
	if c.SMTP.Enabled() {
		if _, err := mail.New(c.SMTP.URL, c.SMTP.Password, c.SMTP.From); err != nil {
			bad("SCHOTY_SMTP_URL/SCHOTY_SMTP_FROM", "use smtps://[user@]host[:port] or smtp://[user@]host[:port] (no password in the URL) and a valid From address")
		}
	} else if c.SMTP.From != "" || c.SMTP.Password != "" {
		bad("SCHOTY_SMTP_URL", "required when SCHOTY_SMTP_FROM or SCHOTY_SMTP_PASSWORD_FILE is set")
	}

	apnsKey := secret("SCHOTY_APNS_KEY_FILE", false)
	c.APNs.KeyID, c.APNs.TeamID = get("SCHOTY_APNS_KEY_ID", ""), get("SCHOTY_APNS_TEAM_ID", "")
	for _, t := range strings.Split(get("SCHOTY_APNS_TOPICS", ""), ",") {
		if t = strings.TrimSpace(t); t == "" {
			continue
		} else if !push.ValidBundleID(t) {
			bad("SCHOTY_APNS_TOPICS", "invalid bundle ID "+strconv.Quote(t))
		}
		c.APNs.Topics = append(c.APNs.Topics, t)
	}
	if apnsKey != "" || c.APNs.KeyID != "" || c.APNs.TeamID != "" || len(c.APNs.Topics) > 0 {
		if apnsKey == "" || c.APNs.KeyID == "" || c.APNs.TeamID == "" || len(c.APNs.Topics) == 0 {
			bad("SCHOTY_APNS_KEY_FILE/SCHOTY_APNS_KEY_ID/SCHOTY_APNS_TEAM_ID/SCHOTY_APNS_TOPICS", "set all four or none")
		} else if key, err := push.ParseKey([]byte(apnsKey)); err != nil {
			bad("SCHOTY_APNS_KEY_FILE", "must be an APNs auth key (.p8, PKCS#8 P-256)")
		} else {
			c.APNs.Key = key
		}
		for name, v := range map[string]string{"SCHOTY_APNS_KEY_ID": c.APNs.KeyID, "SCHOTY_APNS_TEAM_ID": c.APNs.TeamID} {
			if v != "" && !appleID.MatchString(v) {
				bad(name, "10 letters or digits")
			}
		}
	}

	switch get("SCHOTY_SEED_STARTER", "false") {
	case "true":
		c.SeedStarter = true
	case "false":
	default:
		bad("SCHOTY_SEED_STARTER", "true or false")
	}

	switch get("SCHOTY_SEED_UI", "false") {
	case "true":
		c.SeedUI = true
	case "false":
	default:
		bad("SCHOTY_SEED_UI", "true or false")
	}

	switch get("SCHOTY_PUBLIC_BOARDS", "false") {
	case "true":
		c.PublicBoards = true
	case "false":
	default:
		bad("SCHOTY_PUBLIC_BOARDS", "true or false")
	}

	if err := c.LogLevel.UnmarshalText([]byte(get("SCHOTY_LOG_LEVEL", "info"))); err != nil {
		bad("SCHOTY_LOG_LEVEL", "debug|info|warn|error")
	}

	c.DB = DB{
		Host: get("SCHOTY_DB_HOST", "db"), Port: get("SCHOTY_DB_PORT", "5432"), Name: get("SCHOTY_DB_NAME", "schoty"),
		SSLMode: get("SCHOTY_DB_SSLMODE", "disable"), AppUser: get("SCHOTY_DB_APP_USER", "schoty_app"),
		AppPassword: secret("SCHOTY_DB_APP_PASSWORD_FILE", true),
		OwnerUser:   get("SCHOTY_DB_OWNER_USER", ""),
	}
	if c.DB.OwnerUser != "" {
		c.DB.OwnerPassword = secret("SCHOTY_DB_OWNER_PASSWORD_FILE", true)
	}
	if n, err := strconv.ParseInt(get("SCHOTY_DB_MAX_CONNS", "50"), 10, 32); err != nil || n < 1 || n > 1000 {
		bad("SCHOTY_DB_MAX_CONNS", "must be a connection count from 1 to 1000")
	} else {
		c.DB.MaxConns = int32(n)
	}
	switch c.DB.SSLMode {
	case "disable", "require", "verify-ca", "verify-full":
	default:
		bad("SCHOTY_DB_SSLMODE", "disable|require|verify-ca|verify-full")
	}

	if k := secret("SCHOTY_MASTER_KEY_FILE", true); k != "" {
		key, err := base64.StdEncoding.DecodeString(k)
		if err != nil || len(key) != 32 {
			bad("SCHOTY_MASTER_KEY_FILE", "must contain 32 random bytes, base64-encoded (deploy/init-secrets.sh generates it)")
		}
		c.MasterKey = key
	}
	c.AttachmentRoot = get("SCHOTY_ATTACHMENT_ROOT", "./schoty-data/attachments")
	for _, limit := range []struct {
		name, fallback string
		max            int64
		value          *int64
	}{
		{"SCHOTY_ATTACHMENT_MAX_BYTES", "26214400", 250 << 20, &c.AttachmentMaxBytes},
		{"SCHOTY_ATTACHMENT_QUOTA_BYTES", "2147483648", 1 << 50, &c.AttachmentQuotaBytes},
		{"SCHOTY_IMPORT_MAX_BYTES", "2147483648", 1 << 50, &c.ImportMaxBytes},
	} {
		value, err := strconv.ParseInt(get(limit.name, limit.fallback), 10, 64)
		if err != nil || value < 1 || value > limit.max {
			bad(limit.name, fmt.Sprintf("must be a positive byte count up to %d", limit.max))
		} else {
			*limit.value = value
		}
	}
	if c.AttachmentQuotaBytes < c.AttachmentMaxBytes {
		bad("SCHOTY_ATTACHMENT_QUOTA_BYTES", "must be at least the per-file limit")
	}

	c.MetricsToken = secret("SCHOTY_METRICS_TOKEN_FILE", false)
	if iss := get("SCHOTY_OIDC_ISSUER", ""); iss != "" {
		u, err := url.Parse(iss)
		if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil {
			bad("SCHOTY_OIDC_ISSUER", "must be an https URL")
		}
		c.OIDC = OIDC{Issuer: iss, ClientID: get("SCHOTY_OIDC_CLIENT_ID", ""), ClientSecret: secret("SCHOTY_OIDC_CLIENT_SECRET_FILE", true),
			DisplayName: get("SCHOTY_OIDC_DISPLAY_NAME", "Single sign-on"),
			UserGroup:   get("SCHOTY_OIDC_USER_GROUP", ""), AdminGroup: get("SCHOTY_OIDC_ADMIN_GROUP", ""), GroupsClaim: get("SCHOTY_OIDC_GROUPS_CLAIM", "groups")}
		if c.OIDC.ClientID == "" {
			bad("SCHOTY_OIDC_CLIENT_ID", "required when SCHOTY_OIDC_ISSUER is set")
		}
	}
	for _, h := range strings.Split(get("SCHOTY_GIT_PRIVATE_HOSTS", ""), ",") {
		if h = strings.TrimSpace(h); h != "" {
			c.GitPrivateHosts = append(c.GitPrivateHosts, h)
		}
	}
	for _, h := range strings.Split(get("SCHOTY_AI_PRIVATE_HOSTS", ""), ",") {
		if h = strings.TrimSpace(h); h != "" {
			if strings.ContainsAny(h, "/:@ ") && net.ParseIP(h) == nil {
				bad("SCHOTY_AI_PRIVATE_HOSTS", "comma-separated host names or IP addresses, without scheme or port")
				break
			}
			c.AIPrivateHosts = append(c.AIPrivateHosts, strings.ToLower(h))
		}
	}
	for _, h := range strings.Split(get("SCHOTY_PLUGIN_PRIVATE_HOSTS", ""), ",") {
		if h = strings.TrimSpace(h); h != "" {
			if strings.ContainsAny(h, "/:@ ") && net.ParseIP(h) == nil {
				bad("SCHOTY_PLUGIN_PRIVATE_HOSTS", "comma-separated host names or IP addresses, without scheme or port")
				break
			}
			c.PluginPrivateHosts = append(c.PluginPrivateHosts, strings.ToLower(h))
		}
	}
	heartbeat, herr := strconv.Atoi(get("SCHOTY_AGENT_HEARTBEAT_SECONDS", "60"))
	lease, lerr := strconv.Atoi(get("SCHOTY_AGENT_LEASE_SECONDS", "180"))
	switch {
	case herr != nil || heartbeat < 5 || heartbeat > 600:
		bad("SCHOTY_AGENT_HEARTBEAT_SECONDS", "seconds from 5 to 600")
	case lerr != nil || lease < 2*heartbeat || lease > 3600:
		bad("SCHOTY_AGENT_LEASE_SECONDS", "seconds, at least twice the heartbeat and at most 3600")
	default:
		c.AgentHeartbeat, c.AgentLease = time.Duration(heartbeat)*time.Second, time.Duration(lease)*time.Second
	}
	if path := get("SCHOTY_GIT_CA_FILE", ""); path != "" {
		c.gitCAFile = path
		raw, err := os.ReadFile(path)
		if err == nil {
			c.GitRoots, err = git.LoadRoots(raw)
		}
		if err != nil {
			bad("SCHOTY_GIT_CA_FILE", "must be a readable PEM certificate bundle")
		}
	}
	c.Backup = Backup{Target: get("SCHOTY_BACKUP_TARGET", ""), S3Endpoint: get("SCHOTY_BACKUP_S3_ENDPOINT", ""),
		S3Region: get("SCHOTY_BACKUP_S3_REGION", ""), S3AccessKeyID: get("SCHOTY_BACKUP_S3_ACCESS_KEY_ID", ""),
		Runner: get("SCHOTY_BACKUP_RUNNER", "serve")}
	if c.Backup.Runner != "serve" && c.Backup.Runner != "worker" {
		bad("SCHOTY_BACKUP_RUNNER", "serve or worker")
	}
	worker := c.Backup.Runner == "worker"
	switch sched := get("SCHOTY_BACKUP_SCHEDULE", "daily@02:00"); {
	case sched == "off":
	case len(sched) == len("daily@00:00") && strings.HasPrefix(sched, "daily@"):
		h, herr := strconv.Atoi(sched[6:8])
		m, merr := strconv.Atoi(sched[9:11])
		if herr != nil || merr != nil || sched[8] != ':' || h > 23 || m > 59 || h < 0 || m < 0 {
			bad("SCHOTY_BACKUP_SCHEDULE", "off or daily@HH:MM (UTC)")
		}
		c.Backup.Daily, c.Backup.Hour, c.Backup.Minute = c.Backup.Target != "", h, m
	default:
		bad("SCHOTY_BACKUP_SCHEDULE", "off or daily@HH:MM (UTC)")
	}
	for _, keep := range []struct {
		name, fallback string
		value          *int
	}{{"SCHOTY_BACKUP_KEEP_DAILY", "7", &c.Backup.KeepDaily}, {"SCHOTY_BACKUP_KEEP_WEEKLY", "4", &c.Backup.KeepWeekly}} {
		if n, err := strconv.Atoi(get(keep.name, keep.fallback)); err != nil || n < 1 || n > 1000 {
			bad(keep.name, "must be 1 to 1000")
		} else {
			*keep.value = n
		}
	}
	if r := get("SCHOTY_BACKUP_AGE_RECIPIENTS", ""); r != "" {
		for _, key := range strings.Split(r, ",") {
			recipient, err := age.ParseX25519Recipient(strings.TrimSpace(key))
			if err != nil {
				bad("SCHOTY_BACKUP_AGE_RECIPIENTS", "comma-separated age public keys (age1...)")
				break
			}
			c.Backup.Recipients = append(c.Backup.Recipients, recipient)
		}
	}
	// S3 settings are checked whenever they or an s3:// target are set. A server whose
	// backups a worker runs never opens the store, so it may show the target without the
	// credentials; the worker requires them (StoreComplete).
	s3 := strings.HasPrefix(c.Backup.Target, "s3://")
	needS3 := s3 && !worker
	if s3 {
		if bucket, _, _ := strings.Cut(strings.TrimPrefix(c.Backup.Target, "s3://"), "/"); bucket == "" {
			bad("SCHOTY_BACKUP_TARGET", "s3://bucket[/prefix]")
		}
	}
	if c.Backup.S3Endpoint != "" || needS3 {
		u, err := url.Parse(c.Backup.S3Endpoint)
		if err != nil || u.Host == "" || u.Path != "" || u.User != nil || (u.Scheme != "https" && !(u.Scheme == "http" && isLoopback(u.Hostname()))) {
			bad("SCHOTY_BACKUP_S3_ENDPOINT", "required for s3:// targets; https URL (http only for loopback)")
		}
	}
	if needS3 && c.Backup.S3AccessKeyID == "" {
		bad("SCHOTY_BACKUP_S3_ACCESS_KEY_ID", "required for s3:// targets")
	}
	c.Backup.S3Secret = secret("SCHOTY_BACKUP_S3_SECRET_KEY_FILE", needS3)
	if c.Backup.Daily && c.DB.OwnerUser == "" && !worker {
		bad("SCHOTY_BACKUP_TARGET", "scheduled backups need SCHOTY_DB_OWNER_USER (a role that bypasses row-level security) or SCHOTY_BACKUP_RUNNER=worker; set SCHOTY_BACKUP_SCHEDULE=off to disable")
	}

	if c.MetricsToken != "" && len(c.MetricsToken) < 24 {
		bad("SCHOTY_METRICS_TOKEN_FILE", "token must be at least 24 characters")
	}

	if len(errs) > 0 {
		return nil, errors.Join(errs...)
	}
	return c, nil
}

var appleID = regexp.MustCompile(`^[A-Z0-9]{10}$`)

func isLoopback(host string) bool {
	if host == "localhost" {
		return true
	}
	ip, err := netip.ParseAddr(host)
	return err == nil && ip.IsLoopback()
}

// Redacted returns a display-safe view for `schoty config check` and logs.
func (c *Config) Redacted() map[string]string {
	set := func(s string) string {
		if s == "" {
			return "(unset)"
		}
		return "(set)"
	}
	owner := "(unset)"
	if c.DB.OwnerUser != "" {
		owner = c.DB.OwnerUser + " (this process holds owner credentials, which bypass row-level security)"
	}
	proxies := make([]string, len(c.TrustedProxies))
	for i, p := range c.TrustedProxies {
		proxies[i] = p.String()
	}
	return map[string]string{
		"base_url": c.BaseURL.String(), "listen": c.Listen, "tls": set(c.TLSCertFile),
		"trusted_proxies": strings.Join(proxies, ","), "log_level": c.LogLevel.String(),
		"db":              fmt.Sprintf("%s@%s:%s/%s sslmode=%s", c.DB.AppUser, c.DB.Host, c.DB.Port, c.DB.Name, c.DB.SSLMode),
		"db_app_password": set(c.DB.AppPassword), "db_max_conns": strconv.Itoa(int(c.DB.MaxConns)), "migrate_on_start": strconv.FormatBool(c.DB.OwnerUser != ""),
		"master_key": set(string(c.MasterKey)), "metrics": set(c.MetricsToken),
		"oidc_issuer": c.OIDC.Issuer, "oidc_user_group": c.OIDC.UserGroup, "oidc_admin_group": c.OIDC.AdminGroup, "oidc_client_secret": set(c.OIDC.ClientSecret),
		"backup_target": c.Backup.Target, "backup_schedule": backupSchedule(c.Backup),
		"backup_keep":       fmt.Sprintf("%d daily, %d weekly", c.Backup.KeepDaily, c.Backup.KeepWeekly),
		"backup_encryption": fmt.Sprintf("%d age recipients", len(c.Backup.Recipients)), "backup_runner": c.Backup.Runner,
		"db_owner":          owner,
		"git_private_hosts": strings.Join(c.GitPrivateHosts, ","), "git_ca_file": c.gitCAFile,
		"ai_private_hosts": strings.Join(c.AIPrivateHosts, ","), "plugin_private_hosts": strings.Join(c.PluginPrivateHosts, ","),
		"agent_lease": fmt.Sprintf("heartbeat %s, lease %s", c.AgentHeartbeat, c.AgentLease),
		"smtp_url":    c.SMTP.URL, "smtp_from": c.SMTP.From, "smtp_password": set(c.SMTP.Password),
		"public_boards": strconv.FormatBool(c.PublicBoards), "seed_starter": strconv.FormatBool(c.SeedStarter),
		"seed_ui": strconv.FormatBool(c.SeedUI),
		"apns":    set(c.APNs.KeyID), "apns_key_id": c.APNs.KeyID, "apns_topics": strings.Join(c.APNs.Topics, ","),
	}
}

func backupSchedule(b Backup) string {
	if !b.Daily {
		return "off"
	}
	return fmt.Sprintf("daily@%02d:%02d UTC", b.Hour, b.Minute)
}

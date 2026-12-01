// Package config loads and validates runtime configuration from the environment.
// Secrets are read from files (`*_FILE`) and never accepted inline, logged or printed.
package config

import (
	"encoding/base64"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/netip"
	"net/url"
	"os"
	"strconv"
	"strings"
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

	MasterKey    []byte // 32 bytes; encrypts stored integration secrets (P1-2+)
	OIDC         OIDC   // optional single external identity provider
	MetricsToken string // bearer token for /metrics; empty disables the endpoint
}

// OIDC configures one optional OpenID Connect provider (e.g. Authentik). Discovery and
// token requests go only to Issuer; private-network issuers are allowed because the
// administrator configured them explicitly (docs/03 SSRF policy).
type OIDC struct {
	Issuer, ClientID, ClientSecret, DisplayName string
}

func (o OIDC) Enabled() bool { return o.Issuer != "" }

type DB struct {
	Host, Port, Name, SSLMode string
	AppUser, AppPassword      string
	OwnerUser, OwnerPassword  string // migrations only; empty disables migrate-on-start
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

	c := &Config{Listen: get("ATLAS_LISTEN", ":8080")}

	if raw := get("ATLAS_BASE_URL", ""); raw == "" {
		bad("ATLAS_BASE_URL", "required (external URL users and the app use, e.g. https://atlas.example.lan)")
	} else if u, err := url.Parse(raw); err != nil || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		bad("ATLAS_BASE_URL", "must be an absolute URL without credentials, query or fragment")
	} else if u.Scheme != "https" && !(u.Scheme == "http" && isLoopback(u.Hostname())) {
		bad("ATLAS_BASE_URL", "must be https (plain http only for loopback development)")
	} else {
		u.Path = strings.TrimSuffix(u.Path, "/")
		c.BaseURL = u
	}
	if _, _, err := net.SplitHostPort(c.Listen); err != nil {
		bad("ATLAS_LISTEN", "must be host:port")
	}

	c.TLSCertFile, c.TLSKeyFile = get("ATLAS_TLS_CERT_FILE", ""), get("ATLAS_TLS_KEY_FILE", "")
	if (c.TLSCertFile == "") != (c.TLSKeyFile == "") {
		bad("ATLAS_TLS_CERT_FILE/ATLAS_TLS_KEY_FILE", "set both or neither")
	}

	for _, p := range strings.Split(get("ATLAS_TRUSTED_PROXIES", ""), ",") {
		if p = strings.TrimSpace(p); p == "" {
			continue
		}
		prefix, err := netip.ParsePrefix(p)
		if err != nil {
			bad("ATLAS_TRUSTED_PROXIES", "invalid CIDR "+strconv.Quote(p))
			continue
		}
		c.TrustedProxies = append(c.TrustedProxies, prefix)
	}

	if err := c.LogLevel.UnmarshalText([]byte(get("ATLAS_LOG_LEVEL", "info"))); err != nil {
		bad("ATLAS_LOG_LEVEL", "debug|info|warn|error")
	}

	c.DB = DB{
		Host: get("ATLAS_DB_HOST", "db"), Port: get("ATLAS_DB_PORT", "5432"), Name: get("ATLAS_DB_NAME", "atlas"),
		SSLMode: get("ATLAS_DB_SSLMODE", "disable"), AppUser: get("ATLAS_DB_APP_USER", "atlas_app"),
		AppPassword: secret("ATLAS_DB_APP_PASSWORD_FILE", true),
		OwnerUser:   get("ATLAS_DB_OWNER_USER", ""),
	}
	if c.DB.OwnerUser != "" {
		c.DB.OwnerPassword = secret("ATLAS_DB_OWNER_PASSWORD_FILE", true)
	}
	switch c.DB.SSLMode {
	case "disable", "require", "verify-ca", "verify-full":
	default:
		bad("ATLAS_DB_SSLMODE", "disable|require|verify-ca|verify-full")
	}

	if k := secret("ATLAS_MASTER_KEY_FILE", true); k != "" {
		key, err := base64.StdEncoding.DecodeString(k)
		if err != nil || len(key) != 32 {
			bad("ATLAS_MASTER_KEY_FILE", "must contain 32 random bytes, base64-encoded (deploy/init-secrets.sh generates it)")
		}
		c.MasterKey = key
	}
	c.AttachmentRoot = get("ATLAS_ATTACHMENT_ROOT", "./atlas-data/attachments")
	for _, limit := range []struct {
		name, fallback string
		max            int64
		value          *int64
	}{
		{"ATLAS_ATTACHMENT_MAX_BYTES", "26214400", 250 << 20, &c.AttachmentMaxBytes},
		{"ATLAS_ATTACHMENT_QUOTA_BYTES", "2147483648", 1 << 50, &c.AttachmentQuotaBytes},
	} {
		value, err := strconv.ParseInt(get(limit.name, limit.fallback), 10, 64)
		if err != nil || value < 1 || value > limit.max {
			bad(limit.name, fmt.Sprintf("must be a positive byte count up to %d", limit.max))
		} else {
			*limit.value = value
		}
	}
	if c.AttachmentQuotaBytes < c.AttachmentMaxBytes {
		bad("ATLAS_ATTACHMENT_QUOTA_BYTES", "must be at least the per-file limit")
	}

	c.MetricsToken = secret("ATLAS_METRICS_TOKEN_FILE", false)
	if iss := get("ATLAS_OIDC_ISSUER", ""); iss != "" {
		u, err := url.Parse(iss)
		if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil {
			bad("ATLAS_OIDC_ISSUER", "must be an https URL")
		}
		c.OIDC = OIDC{Issuer: iss, ClientID: get("ATLAS_OIDC_CLIENT_ID", ""), ClientSecret: secret("ATLAS_OIDC_CLIENT_SECRET_FILE", true),
			DisplayName: get("ATLAS_OIDC_DISPLAY_NAME", "Single sign-on")}
		if c.OIDC.ClientID == "" {
			bad("ATLAS_OIDC_CLIENT_ID", "required when ATLAS_OIDC_ISSUER is set")
		}
	}
	if c.MetricsToken != "" && len(c.MetricsToken) < 24 {
		bad("ATLAS_METRICS_TOKEN_FILE", "token must be at least 24 characters")
	}

	if len(errs) > 0 {
		return nil, errors.Join(errs...)
	}
	return c, nil
}

func isLoopback(host string) bool {
	if host == "localhost" {
		return true
	}
	ip, err := netip.ParseAddr(host)
	return err == nil && ip.IsLoopback()
}

// Redacted returns a display-safe view for `atlas config check` and logs.
func (c *Config) Redacted() map[string]string {
	set := func(s string) string {
		if s == "" {
			return "(unset)"
		}
		return "(set)"
	}
	proxies := make([]string, len(c.TrustedProxies))
	for i, p := range c.TrustedProxies {
		proxies[i] = p.String()
	}
	return map[string]string{
		"base_url": c.BaseURL.String(), "listen": c.Listen, "tls": set(c.TLSCertFile),
		"trusted_proxies": strings.Join(proxies, ","), "log_level": c.LogLevel.String(),
		"db":              fmt.Sprintf("%s@%s:%s/%s sslmode=%s", c.DB.AppUser, c.DB.Host, c.DB.Port, c.DB.Name, c.DB.SSLMode),
		"db_app_password": set(c.DB.AppPassword), "migrate_on_start": strconv.FormatBool(c.DB.OwnerUser != ""),
		"master_key": set(string(c.MasterKey)), "metrics": set(c.MetricsToken),
		"oidc_issuer": c.OIDC.Issuer, "oidc_client_secret": set(c.OIDC.ClientSecret),
	}
}

//go:build integration

package main

import (
	"bytes"
	"log/slog"
	"strings"
	"testing"

	"schoty/internal/config"
	"schoty/internal/db/dbtest"
)

// A13-3: the server warns at start when accounts are linked to an identity provider but
// single sign-on is not configured, and stays quiet otherwise.
func TestWarnOIDCUnconfigured(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	logged := func(cfg *config.Config) string {
		var buf bytes.Buffer
		warnOIDCUnconfigured(t.Context(), cfg, d.App, slog.New(slog.NewTextHandler(&buf, nil)))
		return buf.String()
	}
	if out := logged(&config.Config{}); out != "" {
		t.Fatalf("no linked account: %q", out)
	}
	if _, err := d.Owner.Exec(t.Context(), `WITH u AS (INSERT INTO users (email, email_normalized, display_name, webauthn_handle)
		VALUES ('sso@example.test', 'sso@example.test', 'SSO', decode(repeat('01', 32), 'hex')) RETURNING id)
		INSERT INTO oidc_identities (issuer, subject, user_id) SELECT 'https://auth.example.test/', 'sub-1', id FROM u`); err != nil {
		t.Fatal(err)
	}
	if out := logged(&config.Config{}); !strings.Contains(out, "single sign-on is not configured") || !strings.Contains(out, "linked_accounts=1") {
		t.Fatalf("linked account without OIDC: %q", out)
	}
	if out := logged(&config.Config{OIDC: config.OIDC{Issuer: "https://auth.example.test/"}}); out != "" {
		t.Fatalf("OIDC configured: %q", out)
	}
}

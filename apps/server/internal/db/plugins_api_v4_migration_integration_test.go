//go:build integration

package db_test

import (
	"os"
	"testing"

	"schoty/internal/db/dbtest"

	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
)

// ADR 0182: an enabled plugin built for API version 2 is disabled with its service identity; one built for
// version 4, and one that was already disabled, stay as they were.
func TestPluginsAPIv4Migration(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := t.Context()
	sqlDB := stdlib.OpenDBFromPool(d.Owner)
	defer sqlDB.Close()
	migrations, err := goose.NewProvider(goose.DialectPostgres, sqlDB, os.DirFS("migrations"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := migrations.DownTo(ctx, 155); err != nil {
		t.Fatal(err)
	}
	id := func(q string, args ...any) string {
		t.Helper()
		var v string
		if err := d.Owner.QueryRow(ctx, q+" RETURNING id", args...).Scan(&v); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
		return v
	}
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := d.Owner.Exec(ctx, q, args...); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	ws := id(`INSERT INTO workspaces (slug, name) VALUES ('ws', 'WS')`)
	owner := id(`INSERT INTO users (email, email_normalized, display_name, webauthn_handle) VALUES ('o@example.test', 'o@example.test', 'O', decode(repeat('01', 32), 'hex'))`)
	n := 1
	install := func(name, apiVersion string, enabled bool) (string, string) {
		t.Helper()
		n++
		user := id(`INSERT INTO users (email, email_normalized, display_name, kind, webauthn_handle)
			VALUES ($1, $1, $2, 'service', decode(lpad(to_hex($3::int), 64, '0'), 'hex'))`, name+"@example.test", name, n)
		exec(`INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')`, ws, user)
		exec(`INSERT INTO service_identities (workspace_id, user_id, created_by) VALUES ($1, $2, $3)`, ws, user, owner)
		token := id(`INSERT INTO api_tokens (workspace_id, user_id, name, prefix, token_hash, scopes, created_by)
			VALUES ($1, $2, 'plugin', $3, decode(lpad(to_hex($4::int), 64, '0'), 'hex'), '{issues:read}', $5)`, ws, user, "schoty_pt_"+name, n, owner)
		plugin := id(`INSERT INTO plugin_installs (workspace_id, plugin_id, manifest, scopes, events, grant_role, user_id, token_id, secret, enabled, created_by)
			VALUES ($1, $2, jsonb_build_object('apiVersion', $3::int), '{issues:read}', '{}', 'viewer', $4, $5, decode(repeat('55', 32), 'hex'), $6, $7)`,
			ws, "example."+name, apiVersion, user, token, enabled, owner)
		return plugin, user
	}
	oldPlugin, oldUser := install("old", "2", true)
	offPlugin, offUser := install("off", "2", false)
	newPlugin, newUser := install("new", "4", true)
	if _, err := migrations.UpTo(ctx, 182); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		name, plugin, user, status string
		enabled                    bool
		version                    int64
	}{
		{"built for API version 2", oldPlugin, oldUser, "disabled", false, 2},
		{"already disabled", offPlugin, offUser, "active", false, 1},
		{"built for API version 4", newPlugin, newUser, "active", true, 1},
	} {
		var enabled, forced bool
		var version int64
		var status string
		if err := d.Owner.QueryRow(ctx, `SELECT p.enabled, p.version, u.status, (SELECT relforcerowsecurity FROM pg_class WHERE oid = 'plugin_installs'::regclass)
			FROM plugin_installs p JOIN users u ON u.id = p.user_id WHERE p.id = $1 AND u.id = $2`, c.plugin, c.user).Scan(&enabled, &version, &status, &forced); err != nil {
			t.Fatal(err)
		}
		if enabled != c.enabled || version != c.version || status != c.status || !forced {
			t.Errorf("%s: enabled %t, version %d, identity %s, row-level security forced %t", c.name, enabled, version, status, forced)
		}
	}
}

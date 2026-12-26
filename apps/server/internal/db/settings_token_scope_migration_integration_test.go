//go:build integration

package db_test

import (
	"fmt"
	"os"
	"testing"

	"schoty/internal/db/dbtest"

	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
)

// ADR 0201: existing tokens keep their scopes; going back takes the settings scope away and removes a token that had
// nothing else.
func TestSettingsTokenScopeMigration(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := t.Context()
	sqlDB := stdlib.OpenDBFromPool(d.Owner)
	defer sqlDB.Close()
	migrations, err := goose.NewProvider(goose.DialectPostgres, sqlDB, os.DirFS("migrations"))
	if err != nil {
		t.Fatal(err)
	}
	var ws, owner string
	if err := d.Owner.QueryRow(ctx, `INSERT INTO workspaces (slug, name) VALUES ('ws', 'WS') RETURNING id`).Scan(&ws); err != nil {
		t.Fatal(err)
	}
	if err := d.Owner.QueryRow(ctx, `INSERT INTO users (email, email_normalized, display_name, webauthn_handle)
		VALUES ('o@example.test', 'o@example.test', 'O', decode(repeat('01', 32), 'hex')) RETURNING id`).Scan(&owner); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Owner.Exec(ctx, `INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1, $2, 'owner')`, ws, owner); err != nil {
		t.Fatal(err)
	}
	n := 0
	add := func(name, scopes string) error {
		n++
		_, err := d.Owner.Exec(ctx, `INSERT INTO api_tokens (workspace_id, user_id, name, prefix, token_hash, scopes, created_by)
			VALUES ($1, $2, $3, 'schoty_pat_abcdef', decode(lpad(to_hex($4::int), 64, '0'), 'hex'), $5::text[], $2)`, ws, owner, name, n, scopes)
		return err
	}
	for name, scopes := range map[string]string{"both": "{mcp,settings}", "only": "{settings}", "old": "{agent,mcp}"} {
		if err := add(name, scopes); err != nil {
			t.Fatal(err)
		}
	}
	if add("bad", "{everything}") == nil || add("none", "{}") == nil {
		t.Fatal("an unknown or empty scope list was stored")
	}
	if _, err := migrations.DownTo(ctx, 199); err != nil {
		t.Fatal(err)
	}
	var left string
	if err := d.Owner.QueryRow(ctx, `SELECT string_agg(name || scopes::text, ' ' ORDER BY name) FROM api_tokens`).Scan(&left); err != nil || left != "both{mcp} old{agent,mcp}" {
		t.Fatalf("after going back: %q, %v", left, err)
	}
	if add("late", "{settings}") == nil {
		t.Fatal("the old schema took the settings scope")
	}
	var forced bool
	if err := d.Owner.QueryRow(ctx, `SELECT relforcerowsecurity FROM pg_class WHERE relname = 'api_tokens'`).Scan(&forced); err != nil || !forced {
		t.Fatal(fmt.Sprint("row-level security is not forced: ", err))
	}
	if _, err := migrations.UpTo(ctx, 200); err != nil {
		t.Fatal(err)
	}
	if err := add("again", "{settings}"); err != nil {
		t.Fatal(err)
	}
}

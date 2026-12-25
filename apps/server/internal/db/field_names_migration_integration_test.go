//go:build integration

package db_test

import (
	"os"
	"strings"
	"testing"

	"schoty/internal/db"
	"schoty/internal/db/dbtest"

	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
)

// Migration 00086 (ADR 0122, A07b-2) makes custom field names unique per workspace in any letter case: the oldest of
// names that differ only in case keeps its name, later ones get " (2)", " (3)", … (skipping numbers already taken in
// any case, shortened to 100 characters) and a new version. Other workspaces and unique names are untouched.
// Afterwards a name differing only in case is refused by the index; Down drops it and keeps the new names.
func TestFieldNamesMigration(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := t.Context()
	sqlDB := stdlib.OpenDBFromPool(d.Owner)
	defer sqlDB.Close()
	migrations, err := goose.NewProvider(goose.DialectPostgres, sqlDB, os.DirFS("migrations"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := migrations.DownTo(ctx, 85); err != nil {
		t.Fatal(err)
	}
	id := func(q string, args ...any) string {
		t.Helper()
		var v string
		if err := d.Owner.QueryRow(ctx, q, args...).Scan(&v); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
		return v
	}
	ws := id(`INSERT INTO workspaces (slug, name) VALUES ('ws', 'WS') RETURNING id`)
	other := id(`INSERT INTO workspaces (slug, name) VALUES ('other', 'Other') RETURNING id`)
	field := func(workspace, name string) string {
		t.Helper()
		return id(`INSERT INTO custom_field_defs (workspace_id, kind, definition)
			VALUES ($1, 'short-text', jsonb_build_object('name', $2::text, 'kind', 'short-text', 'active', true)) RETURNING id`, workspace, name)
	}
	long := strings.Repeat("x", 100)
	dup := field(ws, "QA Dup")
	dupSame := field(ws, "QA Dup")
	dupTaken := field(ws, "qa dup (2)") // a real name the renaming must skip
	dupLower := field(ws, "qa dup")
	otherWorkspace := field(other, "QA Dup")
	longFirst := field(ws, long)
	longSecond := field(ws, strings.ToUpper(long))
	unique := field(ws, "Resolution")

	if err := db.Migrate(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
	name := func(f string) (string, int64) {
		t.Helper()
		var n string
		var v int64
		if err := d.Owner.QueryRow(ctx, `SELECT definition->>'name', version FROM custom_field_defs WHERE id = $1`, f).Scan(&n, &v); err != nil {
			t.Fatal(err)
		}
		return n, v
	}
	for _, c := range []struct {
		label, id, name string
		version         int64
	}{
		{"oldest keeps its name", dup, "QA Dup", 1},
		{"second gets (3), since qa dup (2) is taken", dupSame, "QA Dup (3)", 2},
		{"a name that only looks numbered stays", dupTaken, "qa dup (2)", 1},
		{"third gets (4)", dupLower, "qa dup (4)", 2},
		{"another workspace is separate", otherWorkspace, "QA Dup", 1},
		{"long name kept", longFirst, long, 1},
		{"long duplicate shortened to 100", longSecond, strings.ToUpper(long)[:96] + " (2)", 2},
		{"unique name untouched", unique, "Resolution", 1},
	} {
		if got, version := name(c.id); got != c.name || version != c.version {
			t.Errorf("%s: %q version %d, want %q version %d", c.label, got, version, c.name, c.version)
		}
	}
	if _, err := d.Owner.Exec(ctx, `INSERT INTO custom_field_defs (workspace_id, kind, definition)
		VALUES ($1, 'short-text', '{"name": "RESOLUTION", "kind": "short-text", "active": true}')`, ws); err == nil {
		t.Fatal("a name differing only in case was stored after the migration")
	}

	if _, err := migrations.DownTo(ctx, 85); err != nil {
		t.Fatal(err)
	}
	if got, _ := name(dupSame); got != "QA Dup (3)" {
		t.Fatalf("Down changed a renamed field: %q", got)
	}
	field(ws, "RESOLUTION") // allowed again
	if _, err := d.Owner.Exec(ctx, `DELETE FROM custom_field_defs WHERE workspace_id = $1 AND definition->>'name' = 'RESOLUTION'`, ws); err != nil {
		t.Fatal(err)
	}
	if err := db.Migrate(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
}

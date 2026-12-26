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

// Migration 00072 (ADR 0106) makes milestone names unique per project in any letter case: the oldest of names that
// differ only in case keeps its name, later ones get " (2)", " (3)", … (skipping numbers already taken in any case,
// shortened to 100 characters) and a new version. Other projects and unique names are untouched. Afterwards a name
// differing only in case is refused by the index; Down restores the exact constraint and keeps the new names.
func TestMilestoneNamesMigration(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := t.Context()
	sqlDB := stdlib.OpenDBFromPool(d.Owner)
	defer sqlDB.Close()
	migrations, err := goose.NewProvider(goose.DialectPostgres, sqlDB, os.DirFS("migrations"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := migrations.DownTo(ctx, 71); err != nil {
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
	one := id(`INSERT INTO projects (workspace_id, slug, key, name) VALUES ($1, 'one', 'ONE', 'One') RETURNING id`, ws)
	two := id(`INSERT INTO projects (workspace_id, slug, key, name) VALUES ($1, 'two', 'TWO', 'Two') RETURNING id`, ws)
	at := 0
	milestone := func(project, name string) string {
		t.Helper()
		at++
		return id(`INSERT INTO milestones (workspace_id, project_id, name, created_at) VALUES ($1, $2, $3, '2026-01-01'::timestamptz + $4 * interval '1 minute') RETURNING id`,
			ws, project, name, at)
	}
	long := strings.Repeat("x", 100)
	alpha := milestone(one, "Alpha")
	alphaUpper := milestone(one, "ALPHA")
	alphaTaken := milestone(one, "alpha (2)") // a real name the renaming must skip
	alphaLower := milestone(one, "alpha")
	otherProject := milestone(two, "alpha")
	longFirst := milestone(one, long)
	longSecond := milestone(one, strings.ToUpper(long))
	unique := milestone(one, "Beta")

	if err := db.Migrate(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
	name := func(m string) (string, int64) {
		t.Helper()
		var n string
		var v int64
		if err := d.Owner.QueryRow(ctx, `SELECT name, version FROM milestones WHERE id = $1`, m).Scan(&n, &v); err != nil {
			t.Fatal(err)
		}
		return n, v
	}
	for _, c := range []struct {
		label, id, name string
		version         int64
	}{
		{"oldest keeps its name", alpha, "Alpha", 1},
		{"second gets (3), since alpha (2) is taken", alphaUpper, "ALPHA (3)", 2},
		{"a name that only looks numbered stays", alphaTaken, "alpha (2)", 1},
		{"third gets (4)", alphaLower, "alpha (4)", 2},
		{"another project is separate", otherProject, "alpha", 1},
		{"long name kept", longFirst, long, 1},
		{"long duplicate shortened to 100", longSecond, strings.ToUpper(long)[:96] + " (2)", 2},
		{"unique name untouched", unique, "Beta", 1},
	} {
		if got, version := name(c.id); got != c.name || version != c.version {
			t.Errorf("%s: %q version %d, want %q version %d", c.label, got, version, c.name, c.version)
		}
	}
	if _, err := d.Owner.Exec(ctx, `INSERT INTO milestones (workspace_id, project_id, name) VALUES ($1, $2, 'BETA')`, ws, one); err == nil {
		t.Fatal("a name differing only in case was stored after the migration")
	}

	if _, err := migrations.DownTo(ctx, 71); err != nil {
		t.Fatal(err)
	}
	if got, _ := name(alphaUpper); got != "ALPHA (3)" {
		t.Fatalf("Down changed a renamed milestone: %q", got)
	}
	milestone(one, "BETA") // exact uniqueness only again
	if _, err := d.Owner.Exec(ctx, `DELETE FROM milestones WHERE workspace_id = $1 AND name = 'BETA'`, ws); err != nil {
		t.Fatal(err)
	}
	if err := db.Migrate(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
}

//go:build integration

package db_test

import (
	"os"
	"testing"

	"schoty/internal/db/dbtest"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
)

// A view that chose its card fields before milestone and children were choices keeps showing both.
func TestCardFieldsMigration(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := t.Context()
	sqlDB := stdlib.OpenDBFromPool(d.Owner)
	defer sqlDB.Close()
	migrations, err := goose.NewProvider(goose.DialectPostgres, sqlDB, os.DirFS("migrations"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := migrations.DownTo(ctx, 154); err != nil {
		t.Fatal(err)
	}
	var user, workspace uuid.UUID
	if err := d.Owner.QueryRow(ctx, `INSERT INTO users (email, email_normalized, display_name, webauthn_handle) VALUES ('u@example.test', 'u@example.test', 'U', decode(repeat('45', 32), 'hex')) RETURNING id`).Scan(&user); err != nil {
		t.Fatal(err)
	}
	if err := d.Owner.QueryRow(ctx, `INSERT INTO workspaces (slug, name) VALUES ('acme', 'Acme') RETURNING id`).Scan(&workspace); err != nil {
		t.Fatal(err)
	}
	cases := map[string]struct{ before, up, down string }{
		"chosen":  {`{"layout": "board", "cardFields": ["labels", "blocked"]}`, `{"layout": "board", "cardFields": ["labels", "blocked", "milestone", "children"]}`, `{"layout": "board", "cardFields": ["labels", "blocked"]}`},
		"none":    {`{"layout": "board", "cardFields": []}`, `{"layout": "board", "cardFields": ["milestone", "children"]}`, `{"layout": "board", "cardFields": []}`},
		"default": {`{"layout": "board"}`, `{"layout": "board"}`, `{"layout": "board"}`},
	}
	for name, c := range cases {
		if _, err := d.Owner.Exec(ctx, `INSERT INTO saved_views (workspace_id, name, owner_id, scope, query, display) VALUES ($1, $2, $3, 'personal', '{}', $4)`, workspace, name, user, c.before); err != nil {
			t.Fatal(err)
		}
	}
	check := func(want func(name string) string) {
		t.Helper()
		for name := range cases {
			var same, forced bool
			var got string
			if err := d.Owner.QueryRow(ctx, `SELECT display = $2::jsonb, display::text, (SELECT relforcerowsecurity FROM pg_class WHERE oid = 'saved_views'::regclass) FROM saved_views WHERE name = $1`, name, want(name)).Scan(&same, &got, &forced); err != nil {
				t.Fatal(err)
			}
			if !same || !forced {
				t.Errorf("%s: display %s, row-level security forced %t", name, got, forced)
			}
		}
	}
	if _, err := migrations.UpTo(ctx, 155); err != nil {
		t.Fatal(err)
	}
	check(func(name string) string { return cases[name].up })
	if _, err := migrations.DownTo(ctx, 154); err != nil {
		t.Fatal(err)
	}
	check(func(name string) string { return cases[name].down })
}

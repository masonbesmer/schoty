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

// Migration 00078 (ADR 0111) adds a nullable changes array to issue_activity: existing entries
// keep NULL, a non-array or an oversized value is refused, Down drops it.
func TestIssueActivityChangesMigration(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := t.Context()
	sqlDB := stdlib.OpenDBFromPool(d.Owner)
	defer sqlDB.Close()
	migrations, err := goose.NewProvider(goose.DialectPostgres, sqlDB, os.DirFS("migrations"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := migrations.DownTo(ctx, 77); err != nil {
		t.Fatal(err)
	}
	var workspace, project, user, issue string
	if err := d.Owner.QueryRow(ctx, `INSERT INTO users (email, email_normalized, display_name, webauthn_handle)
		VALUES ('ac@example.test', 'ac@example.test', 'ac', decode(lpad('7b', 64, '0'), 'hex')) RETURNING id`).Scan(&user); err != nil {
		t.Fatal(err)
	}
	if err := d.Owner.QueryRow(ctx, `INSERT INTO workspaces (slug, name) VALUES ('ac', 'AC') RETURNING id`).Scan(&workspace); err != nil {
		t.Fatal(err)
	}
	if err := d.Owner.QueryRow(ctx, `INSERT INTO projects (workspace_id, slug, key, name) VALUES ($1, 'ac', 'AC', 'AC') RETURNING id`, workspace).Scan(&project); err != nil {
		t.Fatal(err)
	}
	if err := d.Owner.QueryRow(ctx, `INSERT INTO issues (workspace_id, project_id, number, title) VALUES ($1, $2, 1, 'I') RETURNING id`, workspace, project).Scan(&issue); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Owner.Exec(ctx, `INSERT INTO issue_activity (workspace_id, issue_id, actor_id, kind, version) VALUES ($1, $2, $3, 'issue.updated', 1)`,
		workspace, issue, user); err != nil {
		t.Fatal(err)
	}
	if err := db.Migrate(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
	var changes *string
	if err := d.Owner.QueryRow(ctx, `SELECT changes::text FROM issue_activity WHERE issue_id = $1`, issue).Scan(&changes); err != nil {
		t.Fatal(err)
	}
	if changes != nil {
		t.Fatalf("existing entry: %v", *changes)
	}
	insert := `INSERT INTO issue_activity (workspace_id, issue_id, actor_id, kind, version, changes) VALUES ($1, $2, $3, 'issue.updated', 2, $4::jsonb)`
	if _, err := d.Owner.Exec(ctx, insert, workspace, issue, user, `[{"field":"parent"}]`); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{`{"field":"parent"}`, `[` + strings.Repeat(`{"field":"`+strings.Repeat("x", 200)+`"},`, 40) + `{}]`} {
		if _, err := d.Owner.Exec(ctx, insert, workspace, issue, user, bad); err == nil {
			t.Fatalf("%.40s accepted", bad)
		}
	}
	if _, err := migrations.DownTo(ctx, 77); err != nil {
		t.Fatal(err)
	}
	var columns int
	if err := d.Owner.QueryRow(ctx, `SELECT count(*) FROM information_schema.columns WHERE table_name = 'issue_activity' AND column_name = 'changes'`).Scan(&columns); err != nil {
		t.Fatal(err)
	}
	if columns != 0 {
		t.Fatal("Down must drop changes")
	}
}

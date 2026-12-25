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

// Migration 00073 (ADR 0106) gives milestones an empty release-notes introduction of at most 10,000 characters;
// 00074 (ADR 0105) adds issue_unfollows, whose rows go with the issue and with the membership. Down drops both.
func TestReleaseNotesAndUnfollowsMigrations(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := t.Context()
	sqlDB := stdlib.OpenDBFromPool(d.Owner)
	defer sqlDB.Close()
	migrations, err := goose.NewProvider(goose.DialectPostgres, sqlDB, os.DirFS("migrations"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := migrations.DownTo(ctx, 72); err != nil {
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
	exec := func(q string, args ...any) error {
		_, err := d.Owner.Exec(ctx, q, args...)
		return err
	}
	ws := id(`INSERT INTO workspaces (slug, name) VALUES ('ws', 'WS') RETURNING id`)
	project := id(`INSERT INTO projects (workspace_id, slug, key, name) VALUES ($1, 'rel', 'REL', 'Rel') RETURNING id`, ws)
	milestone := id(`INSERT INTO milestones (workspace_id, project_id, name) VALUES ($1, $2, '1.0') RETURNING id`, ws, project)

	if err := db.Migrate(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
	if notes := id(`SELECT release_notes FROM milestones WHERE id = $1`, milestone); notes != "" {
		t.Fatalf("existing milestone: %q", notes)
	}
	if err := exec(`UPDATE milestones SET release_notes = $2 WHERE id = $1`, milestone, strings.Repeat("a", 10000)); err != nil {
		t.Fatal(err)
	}
	if exec(`UPDATE milestones SET release_notes = $2 WHERE id = $1`, milestone, strings.Repeat("a", 10001)) == nil {
		t.Fatal("an introduction over 10,000 characters was stored")
	}

	user := id(`INSERT INTO users (email, email_normalized, display_name, webauthn_handle)
		VALUES ('unfollow@example.test', 'unfollow@example.test', 'u', decode(lpad('7b', 64, '0'), 'hex')) RETURNING id`)
	if err := exec(`INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')`, ws, user); err != nil {
		t.Fatal(err)
	}
	issue := func(number int) string {
		return id(`INSERT INTO issues (workspace_id, project_id, number, title, type_key, status, creator_id) VALUES ($1, $2, $3, 'I', 'task', 'todo', $4) RETURNING id`,
			ws, project, number, user)
	}
	first, second := issue(1), issue(2)
	for _, i := range []string{first, second} {
		if err := exec(`INSERT INTO issue_unfollows (workspace_id, issue_id, user_id) VALUES ($1, $2, $3)`, ws, i, user); err != nil {
			t.Fatal(err)
		}
	}
	count := func() string { return id(`SELECT count(*)::text FROM issue_unfollows WHERE user_id = $1`, user) }
	if err := exec(`DELETE FROM issues WHERE id = $1`, first); err != nil {
		t.Fatal(err)
	}
	if n := count(); n != "1" {
		t.Fatalf("after deleting an issue: %s rows", n)
	}
	if err := exec(`DELETE FROM workspace_memberships WHERE workspace_id = $1 AND user_id = $2`, ws, user); err != nil {
		t.Fatal(err)
	}
	if n := count(); n != "0" {
		t.Fatalf("after leaving the workspace: %s rows", n)
	}

	if _, err := migrations.DownTo(ctx, 72); err != nil {
		t.Fatal(err)
	}
	var columns int
	if err := d.Owner.QueryRow(ctx, `SELECT count(*) FROM information_schema.columns WHERE table_name = 'milestones' AND column_name = 'release_notes'`).Scan(&columns); err != nil || columns != 0 {
		t.Fatalf("Down kept release_notes: %d %v", columns, err)
	}
	if exec(`SELECT 1 FROM issue_unfollows`) == nil {
		t.Fatal("Down kept issue_unfollows")
	}
	if err := db.Migrate(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
}

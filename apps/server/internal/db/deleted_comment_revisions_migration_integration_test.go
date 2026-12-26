//go:build integration

package db_test

import (
	"os"
	"strings"
	"testing"

	"schoty/internal/db"
	"schoty/internal/db/dbtest"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
)

// ADR 0173: migration 00142 blanks the revisions of comments deleted before it and leaves every other
// revision as it was, and its Down takes only the grant back.
func TestDeletedCommentRevisionsMigration(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := t.Context()
	sqlDB := stdlib.OpenDBFromPool(d.Owner)
	defer sqlDB.Close()
	migrations, err := goose.NewProvider(goose.DialectPostgres, sqlDB, os.DirFS("migrations"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := migrations.DownTo(ctx, 141); err != nil {
		t.Fatal(err)
	}
	canUpdate := func() (ok bool) {
		t.Helper()
		if err := d.Owner.QueryRow(ctx, `SELECT has_column_privilege('schoty_app', 'comment_revisions', 'body', 'UPDATE')`).Scan(&ok); err != nil {
			t.Fatal(err)
		}
		return ok
	}
	if canUpdate() {
		t.Fatal("the app may update revisions before the migration")
	}
	var user, workspace, project, issue uuid.UUID
	for _, step := range []struct {
		into  *uuid.UUID
		query string
		args  func() []any
	}{
		{&user, `INSERT INTO users (email, email_normalized, display_name, webauthn_handle) VALUES ('u@example.test', 'u@example.test', 'U', decode(repeat('45', 32), 'hex')) RETURNING id`, func() []any { return nil }},
		{&workspace, `INSERT INTO workspaces (slug, name) VALUES ('acme', 'Acme') RETURNING id`, func() []any { return nil }},
		{&project, `INSERT INTO projects (workspace_id, slug, key, name, visibility) VALUES ($1, 'eng', 'ENG', 'Engineering', 'private') RETURNING id`, func() []any { return []any{workspace} }},
		{&issue, `INSERT INTO issues (workspace_id, project_id, number, title, type_key, status, priority, description, creator_id)
			VALUES ($1, $2, 1, 'I', 'task', 'backlog', 'none', '{"type":"doc","schemaVersion":1,"content":[]}', $3) RETURNING id`, func() []any { return []any{workspace, project, user} }},
	} {
		if err := d.Owner.QueryRow(ctx, step.query, step.args()...).Scan(step.into); err != nil {
			t.Fatal(step.query, err)
		}
	}
	comment := func(deleted bool) uuid.UUID {
		t.Helper()
		var id uuid.UUID
		if err := d.Owner.QueryRow(ctx, `INSERT INTO issue_comments (workspace_id, issue_id, author_id, body, deleted_at)
			VALUES ($1, $2, $3, CASE WHEN $4 THEN NULL ELSE '{}'::jsonb END, CASE WHEN $4 THEN now() END) RETURNING id`, workspace, issue, user, deleted).Scan(&id); err != nil {
			t.Fatal(err)
		}
		if _, err := d.Owner.Exec(ctx, `INSERT INTO comment_revisions (workspace_id, issue_id, comment_id, version, body, edited_by)
			SELECT $1, $2, $3, v, '{"type":"doc","schemaVersion":1,"content":[{"type":"paragraph","content":[{"type":"text","text":"earlier words"}]}]}', $4 FROM generate_series(1, 2) v`,
			workspace, issue, id, user); err != nil {
			t.Fatal(err)
		}
		return id
	}
	gone, kept := comment(true), comment(false)
	if err := db.Migrate(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
	text := func(id uuid.UUID) (n int, all string) {
		t.Helper()
		if err := d.Owner.QueryRow(ctx, `SELECT count(*), string_agg(body::text, '') FROM comment_revisions WHERE comment_id = $1 AND edited_by = $2`, id, user).Scan(&n, &all); err != nil {
			t.Fatal(err)
		}
		return n, all
	}
	if n, all := text(gone); n != 2 || strings.Contains(all, "earlier") {
		t.Errorf("deleted comment: %d revisions, %s", n, all)
	}
	if n, all := text(kept); n != 2 || strings.Count(all, "earlier words") != 2 {
		t.Errorf("live comment: %d revisions, %s", n, all)
	}
	var forced int
	if err := d.Owner.QueryRow(ctx, `SELECT count(*) FROM pg_class WHERE relname IN ('comment_revisions', 'issue_comments') AND relforcerowsecurity`).Scan(&forced); err != nil || forced != 2 {
		t.Errorf("row-level security forced again on %d of 2 tables: %v", forced, err)
	}
	if !canUpdate() {
		t.Error("the app may not update revisions after the migration")
	}
	if _, err := migrations.DownTo(ctx, 141); err != nil {
		t.Fatal(err)
	}
	if canUpdate() {
		t.Error("Down left the grant")
	}
}

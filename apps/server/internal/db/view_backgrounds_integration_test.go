//go:build integration

package db_test

import (
	"os"
	"testing"

	"schoty/internal/db"
	"schoty/internal/db/dbtest"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
)

// V8-2: migration 00050 lets an attachment belong to exactly one issue or saved view of its
// own workspace (ADR 0061), under the table's RLS, and rolls back.
func TestViewBackgroundMigration(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := t.Context()
	f := seed(t, d)
	var user, viewA, viewB, issue uuid.UUID
	if err := d.Owner.QueryRow(ctx, `INSERT INTO users (email,email_normalized,display_name,webauthn_handle)
		VALUES ('u@example.test','u@example.test','U',decode(repeat('44',32),'hex')) RETURNING id`).Scan(&user); err != nil {
		t.Fatal(err)
	}
	for workspace, id := range map[uuid.UUID]*uuid.UUID{f.workspaceA: &viewA, f.workspaceB: &viewB} {
		if err := d.Owner.QueryRow(ctx, `INSERT INTO saved_views (workspace_id,name,owner_id,scope,query) VALUES ($1,'V',$2,'workspace','{}') RETURNING id`,
			workspace, user).Scan(id); err != nil {
			t.Fatal(err)
		}
	}
	if err := d.Owner.QueryRow(ctx, `INSERT INTO issues (workspace_id,project_id,number,title) VALUES ($1,$2,1,'I') RETURNING id`, f.workspaceA, f.projA).Scan(&issue); err != nil {
		t.Fatal(err)
	}
	const insert = `INSERT INTO issue_attachments (workspace_id,issue_id,view_id,uploader_id,name,byte_size,sha256) VALUES ($1,$2,$3,$4,'background',1,repeat('a',64))`
	if _, err := d.Owner.Exec(ctx, insert, f.workspaceA, nil, viewA, user); err != nil {
		t.Fatal(err)
	}
	for name, c := range map[string]struct {
		issue, view any
		code        string
	}{"both owners": {issue, viewA, "23514"}, "no owner": {nil, nil, "23514"}, "other workspace's view": {nil, viewB, "23503"}} {
		if _, err := d.Owner.Exec(ctx, insert, f.workspaceA, c.issue, c.view, user); pgCode(err) != c.code {
			t.Fatalf("%s: %v", name, err)
		}
	}
	var seen int
	if err := db.InWorkspaceTx(ctx, d.App, f.workspaceB, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT count(*) FROM issue_attachments`).Scan(&seen)
	}); err != nil || seen != 0 {
		t.Fatalf("workspace B saw %d attachments: %v", seen, err)
	}
	err := db.InWorkspaceTx(ctx, d.App, f.workspaceB, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, insert, f.workspaceA, nil, viewA, user)
		return err
	})
	if pgCode(err) != "42501" {
		t.Fatalf("cross-tenant insert: %v", err)
	}

	// Down removes view images and the display references to them.
	if _, err := d.Owner.Exec(ctx, `UPDATE saved_views SET display = display || '{"backgroundImage":"x"}' WHERE id = $1`, viewA); err != nil {
		t.Fatal(err)
	}
	sqlDB := stdlib.OpenDBFromPool(d.Owner)
	defer sqlDB.Close()
	migrations, err := goose.NewProvider(goose.DialectPostgres, sqlDB, os.DirFS("migrations"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := migrations.DownTo(ctx, 49); err != nil {
		t.Fatal(err)
	}
	var rows, refs, columns int
	if err := d.Owner.QueryRow(ctx, `SELECT (SELECT count(*) FROM issue_attachments), (SELECT count(*) FROM saved_views WHERE display ? 'backgroundImage'),
		(SELECT count(*) FROM information_schema.columns WHERE table_name = 'issue_attachments' AND column_name = 'view_id')`).Scan(&rows, &refs, &columns); err != nil ||
		rows != 0 || refs != 0 || columns != 0 {
		t.Fatalf("after rollback: %d rows, %d references, %d columns, %v", rows, refs, columns, err)
	}
	if err := db.Migrate(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
}

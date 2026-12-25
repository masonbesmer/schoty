//go:build integration

package db_test

import (
	"os"
	"testing"

	"schoty/internal/db"
	"schoty/internal/db/dbtest"

	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
)

// Migration 00070 (ADR 0104) records who deleted a workspace: an already deleted workspace takes the
// actor of its latest workspace.deleted audit event, a live one stays empty, the column may only be
// set on a deleted workspace, and Down drops it.
func TestWorkspaceDeletedByMigration(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := t.Context()
	sqlDB := stdlib.OpenDBFromPool(d.Owner)
	defer sqlDB.Close()
	migrations, err := goose.NewProvider(goose.DialectPostgres, sqlDB, os.DirFS("migrations"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := migrations.DownTo(ctx, 69); err != nil {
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
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := d.Owner.Exec(ctx, q, args...); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	user := func(n string) string {
		return id(`INSERT INTO users (email, email_normalized, display_name, webauthn_handle)
			VALUES ($1 || '@example.test', $1 || '@example.test', $1, decode(lpad(md5($1), 64, '0'), 'hex')) RETURNING id`, n)
	}
	earlier, later := user("earlier"), user("later")
	deleted := id(`INSERT INTO workspaces (slug, name, deleted_at) VALUES ('gone', 'Gone', now()) RETURNING id`)
	live := id(`INSERT INTO workspaces (slug, name) VALUES ('live', 'Live') RETURNING id`)
	audit := `INSERT INTO audit_events (actor_user_id, workspace_id, action, target_type, target_id, details, occurred_at)
		VALUES ($1, $2::uuid, 'workspace.deleted', 'workspace', $2::text, '{}', now() - $3::interval)`
	exec(audit, earlier, deleted, "2 days") // deleted, restored, deleted again
	exec(audit, later, deleted, "1 hour")
	exec(audit, earlier, live, "3 days") // restored since: stays empty

	if err := db.Migrate(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
	var by *string
	if err := d.Owner.QueryRow(ctx, `SELECT deleted_by::text FROM workspaces WHERE id = $1`, deleted).Scan(&by); err != nil || by == nil || *by != later {
		t.Fatalf("deleted workspace: %v %v", by, err)
	}
	if err := d.Owner.QueryRow(ctx, `SELECT deleted_by::text FROM workspaces WHERE id = $1`, live).Scan(&by); err != nil || by != nil {
		t.Fatalf("live workspace: %v %v", by, err)
	}
	if _, err := d.Owner.Exec(ctx, `UPDATE workspaces SET deleted_by = $2 WHERE id = $1`, live, earlier); err == nil {
		t.Fatal("deleted_by set on a live workspace")
	}
	if _, err := migrations.DownTo(ctx, 69); err != nil {
		t.Fatal(err)
	}
	var columns int
	if err := d.Owner.QueryRow(ctx, `SELECT count(*) FROM information_schema.columns WHERE table_name = 'workspaces' AND column_name = 'deleted_by'`).Scan(&columns); err != nil || columns != 0 {
		t.Fatalf("Down must drop deleted_by: %d %v", columns, err)
	}
}

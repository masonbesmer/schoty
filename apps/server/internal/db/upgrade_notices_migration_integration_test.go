//go:build integration

package db_test

import (
	"os"
	"slices"
	"testing"

	"schoty/internal/db"
	"schoty/internal/db/dbtest"

	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
)

// Migration 00061 (ADR 0083) gives the 2.0 notice to active instance administrators and to
// owners and admins of a workspace that is not deleted, and nobody else; Down drops it.
func TestUpgradeNoticesMigration(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := t.Context()
	sqlDB := stdlib.OpenDBFromPool(d.Owner)
	defer sqlDB.Close()
	migrations, err := goose.NewProvider(goose.DialectPostgres, sqlDB, os.DirFS("migrations"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := migrations.DownTo(ctx, 60); err != nil {
		t.Fatal(err)
	}
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := d.Owner.Exec(ctx, q, args...); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	workspace := func(slug string, deleted bool) string {
		t.Helper()
		var id string
		if err := d.Owner.QueryRow(ctx, `INSERT INTO workspaces (slug, name, deleted_at) VALUES ($1, $1, CASE WHEN $2 THEN now() END) RETURNING id`, slug, deleted).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	live, deleted := workspace("live", false), workspace("gone", true)
	n := 0
	user := func(name, status string, admin bool, memberships ...[2]string) {
		t.Helper()
		n++
		var id string
		if err := d.Owner.QueryRow(ctx, `INSERT INTO users (email, email_normalized, display_name, status, is_instance_admin, webauthn_handle)
			VALUES ($1, $1, $1, $2, $3, decode(lpad(to_hex($4::int), 64, '0'), 'hex')) RETURNING id`,
			name+"@example.test", status, admin, n).Scan(&id); err != nil {
			t.Fatal(err)
		}
		for _, m := range memberships {
			exec(`INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1, $2, $3)`, m[0], id, m[1])
		}
	}
	user("instance-admin", "active", true)
	user("owner", "active", false, [2]string{live, "owner"})
	user("admin", "active", false, [2]string{live, "member"}, [2]string{deleted, "owner"}, [2]string{workspace("other", false), "admin"})
	user("member", "active", false, [2]string{live, "member"})
	user("guest", "active", false, [2]string{live, "guest"})
	user("disabled-admin", "disabled", true, [2]string{live, "owner"})
	user("deleted-workspace-owner", "active", false, [2]string{deleted, "owner"})

	if err := db.Migrate(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
	rows, err := d.Owner.Query(ctx, `SELECT u.display_name FROM upgrade_notices n JOIN users u ON u.id = n.user_id
		WHERE n.key = 'workspaces-2.0' AND n.dismissed_at IS NULL AND n.created_at > now() - interval '1 minute' ORDER BY 1`)
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			t.Fatal(err)
		}
		got = append(got, name)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	if want := []string{"admin@example.test", "instance-admin@example.test", "owner@example.test"}; !slices.Equal(got, want) {
		t.Fatalf("notices for %v, want %v", got, want)
	}

	if _, err := migrations.DownTo(ctx, 60); err != nil {
		t.Fatal(err)
	}
	var exists bool
	if err := d.Owner.QueryRow(ctx, `SELECT to_regclass('upgrade_notices') IS NOT NULL`).Scan(&exists); err != nil || exists {
		t.Fatalf("upgrade_notices after Down: %v %v", exists, err)
	}
	if err := db.Migrate(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
}

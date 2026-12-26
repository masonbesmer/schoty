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

// Migration 00063 (ADR 0083) gives every project one default board: an existing project
// board becomes it, other projects get one owned by their first owner, with columns from
// the todo, active and done statuses of the Task type's workflow. Down soft-deletes the
// boards it cannot express and drops the column.
func TestProjectViewsMigration(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := t.Context()
	sqlDB := stdlib.OpenDBFromPool(d.Owner)
	defer sqlDB.Close()
	migrations, err := goose.NewProvider(goose.DialectPostgres, sqlDB, os.DirFS("migrations"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := migrations.DownTo(ctx, 62); err != nil {
		t.Fatal(err)
	}
	id := func(q string, args ...any) string {
		t.Helper()
		var v string
		if err := d.Owner.QueryRow(ctx, q+" RETURNING id", args...).Scan(&v); err != nil {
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
	ws := id(`INSERT INTO workspaces (slug, name) VALUES ('ws', 'WS')`)
	n := 0
	user := func(name, role string) string {
		t.Helper()
		n++
		u := id(`INSERT INTO users (email, email_normalized, display_name, webauthn_handle)
			VALUES ($1, $1, $1, decode(lpad(to_hex($2::int), 64, '0'), 'hex'))`, name+"@example.test", n)
		exec(`INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1, $2, $3)`, ws, u, role)
		return u
	}
	member := user("member", "member")
	owner := user("owner", "owner")
	plain := id(`INSERT INTO projects (workspace_id, slug, key, name) VALUES ($1, 'plain', 'PLN', 'Plain')`, ws)
	boarded := id(`INSERT INTO projects (workspace_id, slug, key, name) VALUES ($1, 'boarded', 'BRD', 'Boarded')`, ws)
	custom := id(`INSERT INTO projects (workspace_id, slug, key, name) VALUES ($1, 'custom', 'CST', 'Custom')`, ws)
	existing := id(`INSERT INTO saved_views (workspace_id, name, owner_id, scope, project_id, display)
		VALUES ($1, 'Team board', $2, 'project', $3, '{"layout": "board"}')`, ws, member, boarded)
	flow := id(`INSERT INTO workflows (workspace_id, name, latest_version) VALUES ($1, 'Strict', 1)`, ws)
	exec(`INSERT INTO workflow_versions (workspace_id, workflow_id, version, definition) VALUES ($1, $2, 1, $3)`, ws, flow,
		`{"initialStatus": "idea", "statuses": [{"id": "idea", "name": "Idea", "category": "backlog"}, {"id": "ready", "name": "Ready", "category": "todo"},
		{"id": "doing", "name": "Doing", "category": "active"}, {"id": "review", "name": "Review", "category": "active"},
		{"id": "shipped", "name": "Shipped", "category": "done"}], "transitions": []}`)
	exec(`UPDATE project_type_configs SET workflow_id = $3, workflow_version = 1 WHERE (workspace_id, project_id, type_key) = ($1, $2, 'task')`, ws, custom, flow)

	if err := db.Migrate(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
	board := func(project string) (string, string) {
		t.Helper()
		var view, viewOwner string
		var count int
		if err := d.Owner.QueryRow(ctx, `SELECT count(*), min(id::text), min(owner_id::text) FROM saved_views
			WHERE project_id = $1 AND project_default AND deleted_at IS NULL`, project).Scan(&count, &view, &viewOwner); err != nil || count != 1 {
			t.Fatalf("default boards of %s: %d %v", project, count, err)
		}
		return view, viewOwner
	}
	columns := func(view string) []string {
		t.Helper()
		rows, err := d.Owner.Query(ctx, `SELECT name FROM board_columns WHERE view_id = $1 ORDER BY position`, view)
		if err != nil {
			t.Fatal(err)
		}
		var names []string
		for rows.Next() {
			var name string
			if err := rows.Scan(&name); err != nil {
				t.Fatal(err)
			}
			names = append(names, name)
		}
		return names
	}
	mapped := func(view, typeKey string) []string {
		t.Helper()
		rows, err := d.Owner.Query(ctx, `SELECT c.name || ':' || m.status || ':' || m.is_default FROM column_status_mappings m
			JOIN board_columns c ON c.id = m.column_id WHERE m.view_id = $1 AND m.type_key = $2 ORDER BY c.position, m.status`, view, typeKey)
		if err != nil {
			t.Fatal(err)
		}
		var got []string
		for rows.Next() {
			var s string
			if err := rows.Scan(&s); err != nil {
				t.Fatal(err)
			}
			got = append(got, s)
		}
		return got
	}

	plainBoard, plainOwner := board(plain)
	// db.Migrate runs on to 00066 (ADR 0096), which adds the Canceled column to the untouched default board.
	if plainOwner != owner || !slices.Equal(columns(plainBoard), []string{"To do", "In progress", "Done", "Canceled"}) {
		t.Fatalf("plain board: owner %s columns %v", plainOwner, columns(plainBoard))
	}
	if got := mapped(plainBoard, "bug"); !slices.Equal(got, []string{"To do:todo:true", "In progress:active:true", "Done:done:true", "Canceled:canceled:true"}) {
		t.Fatalf("plain bug mappings: %v", got)
	}
	if view, _ := board(boarded); view != existing {
		t.Fatalf("existing project board %s did not become the default (%s)", existing, view)
	}
	customBoard, _ := board(custom)
	if !slices.Equal(columns(customBoard), []string{"Ready", "Doing", "Review", "Shipped"}) {
		t.Fatalf("custom board columns: %v", columns(customBoard))
	}
	// The built-in types keep the default workflow: each status goes to the first column of its category.
	if got := mapped(customBoard, "task"); !slices.Equal(got, []string{"Ready:ready:true", "Doing:doing:true", "Review:review:true", "Shipped:shipped:true"}) {
		t.Fatalf("custom task mappings: %v", got)
	}
	if got := mapped(customBoard, "bug"); !slices.Equal(got, []string{"Ready:todo:false", "Doing:active:false", "Shipped:done:false"}) {
		t.Fatalf("custom bug mappings: %v", got)
	}

	if _, err := migrations.DownTo(ctx, 62); err != nil {
		t.Fatal(err)
	}
	var live int
	var column bool
	if err := d.Owner.QueryRow(ctx, `SELECT (SELECT count(*) FROM saved_views WHERE deleted_at IS NULL AND workspace_id = $1),
		EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'saved_views' AND column_name = 'project_default')`, ws).Scan(&live, &column); err != nil || live != 1 || column {
		t.Fatalf("after Down: %d live views, column %v, %v", live, column, err)
	}
	if err := db.Migrate(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
}

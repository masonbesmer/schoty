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

// Migration 00066 (ADR 0096) gives default boards a Canceled column: an untouched default board gets the canceled
// category in its filter and a column per canceled status of its main type, mapped for every type; a board whose
// filter was edited stays as it was; new default boards are created with it. Down restores the three-column
// functions and leaves boards as they are.
func TestDefaultBoardCanceledMigration(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := t.Context()
	sqlDB := stdlib.OpenDBFromPool(d.Owner)
	defer sqlDB.Close()
	migrations, err := goose.NewProvider(goose.DialectPostgres, sqlDB, os.DirFS("migrations"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := migrations.DownTo(ctx, 65); err != nil {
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
	ws := id(`INSERT INTO workspaces (slug, name) VALUES ('ws', 'WS') RETURNING id`)
	owner := id(`INSERT INTO users (email, email_normalized, display_name, webauthn_handle)
		VALUES ('o@example.test', 'o@example.test', 'Owner', decode(lpad('1', 64, '0'), 'hex')) RETURNING id`)
	exec(`INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1, $2, 'owner')`, ws, owner)
	project := func(key string) string {
		t.Helper()
		return id(`INSERT INTO projects (workspace_id, slug, key, name) VALUES ($1, lower($2), $2, $2) RETURNING id`, ws, key)
	}
	board := func(p string) string {
		t.Helper()
		return id(`SELECT schoty_create_default_board($1, $2, $3)::text`, ws, p, owner)
	}
	plain, edited, custom := project("PLN"), project("EDT"), project("CST")
	flow := id(`INSERT INTO workflows (workspace_id, name, latest_version) VALUES ($1, 'Custom', 1) RETURNING id`, ws)
	exec(`INSERT INTO workflow_versions (workspace_id, workflow_id, version, definition) VALUES ($1, $2, 1, $3)`, ws, flow,
		`{"initialStatus": "idea", "statuses": [{"id": "idea", "name": "Idea", "category": "backlog"}, {"id": "ready", "name": "Ready", "category": "todo"},
		{"id": "shipped", "name": "Shipped", "category": "done"}, {"id": "dropped", "name": "Dropped", "category": "canceled"}], "transitions": []}`)
	exec(`UPDATE project_type_configs SET workflow_id = $3, workflow_version = 1 WHERE (workspace_id, project_id, type_key) = ($1, $2, 'task')`, ws, custom, flow)
	plainBoard, editedBoard, customBoard := board(plain), board(edited), board(custom)
	exec(`UPDATE saved_views SET query = jsonb_build_object('filter', jsonb_build_object('kind', 'project', 'id', project_id::text)) WHERE id = $1`, editedBoard)

	if err := db.Migrate(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
	type mapping struct {
		column, typeKey, status string
		isDefault               bool
	}
	columns := func(view string) ([]string, []mapping) {
		t.Helper()
		var names []string
		rows, err := d.Owner.Query(ctx, `SELECT name FROM board_columns WHERE view_id = $1 ORDER BY position`, view)
		if err != nil {
			t.Fatal(err)
		}
		for rows.Next() {
			var name string
			if err := rows.Scan(&name); err != nil {
				t.Fatal(err)
			}
			names = append(names, name)
		}
		rows.Close()
		var maps []mapping
		rows, err = d.Owner.Query(ctx, `SELECT c.name, m.type_key, m.status, m.is_default FROM column_status_mappings m
			JOIN board_columns c ON (c.workspace_id, c.view_id, c.id) = (m.workspace_id, m.view_id, m.column_id)
			WHERE m.view_id = $1 ORDER BY c.position, m.type_key`, view)
		if err != nil {
			t.Fatal(err)
		}
		for rows.Next() {
			var m mapping
			if err := rows.Scan(&m.column, &m.typeKey, &m.status, &m.isDefault); err != nil {
				t.Fatal(err)
			}
			maps = append(maps, m)
		}
		rows.Close()
		return names, maps
	}
	hasCanceledFilter := func(view string) bool {
		t.Helper()
		var found bool
		if err := d.Owner.QueryRow(ctx, `SELECT jsonb_path_exists(query, '$.** ? (@.kind == "status-category" && @.value == "canceled")') FROM saved_views WHERE id = $1`, view).Scan(&found); err != nil {
			t.Fatal(err)
		}
		return found
	}
	canceledMappings := func(maps []mapping, column string) []mapping {
		var out []mapping
		for _, m := range maps {
			if m.column == column {
				out = append(out, m)
			}
		}
		return out
	}

	// The untouched board: a Canceled column after Done that every type's canceled status maps to.
	names, maps := columns(plainBoard)
	if !slices.Equal(names, []string{"To do", "In progress", "Done", "Canceled"}) || !hasCanceledFilter(plainBoard) {
		t.Fatalf("plain board after the migration: %v, canceled filter %v", names, hasCanceledFilter(plainBoard))
	}
	if got := canceledMappings(maps, "Canceled"); len(got) != 4 || slices.ContainsFunc(got, func(m mapping) bool { return m.status != "canceled" || !m.isDefault }) {
		t.Fatalf("plain board Canceled mappings: %v", got)
	}

	// The edited board keeps its filter and columns.
	if names, _ := columns(editedBoard); slices.Contains(names, "Canceled") || hasCanceledFilter(editedBoard) {
		t.Fatalf("edited board changed: %v", names)
	}

	// The custom workflow's canceled status names the column; the other types' built-in Canceled maps to it.
	names, maps = columns(customBoard)
	if !slices.Equal(names, []string{"Ready", "Shipped", "Dropped"}) {
		t.Fatalf("custom board columns: %v", names)
	}
	for _, m := range canceledMappings(maps, "Dropped") {
		if (m.typeKey == "task") != (m.status == "dropped") || m.isDefault != (m.status == "dropped") {
			t.Fatalf("custom board Dropped mapping: %v", m)
		}
	}
	if got := canceledMappings(maps, "Dropped"); len(got) != 4 {
		t.Fatalf("custom board Dropped mappings: %v", got)
	}

	// A new project's default board has the Canceled column from the start.
	if names, _ := columns(board(project("NEW"))); !slices.Equal(names, []string{"To do", "In progress", "Done", "Canceled"}) {
		t.Fatalf("new default board: %v", names)
	}

	// Down: new boards get three columns again; upgraded boards keep their Canceled column.
	if _, err := migrations.DownTo(ctx, 65); err != nil {
		t.Fatal(err)
	}
	if names, _ := columns(board(project("OLD"))); !slices.Equal(names, []string{"To do", "In progress", "Done"}) {
		t.Fatalf("default board after Down: %v", names)
	}
	if names, _ := columns(plainBoard); !slices.Contains(names, "Canceled") {
		t.Fatalf("plain board after Down: %v", names)
	}
	if err := db.Migrate(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
}

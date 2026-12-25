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

// V8-1: the task-item counting that maintains issues.checklist_total/_done (ADR 0060).
func TestChecklistCounting(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	item := func(checked string, nested ...string) string {
		content := `[{"type":"paragraph","content":[{"type":"text","text":"x"}]}`
		for _, n := range nested {
			content += `,{"type":"taskList","content":[` + n + `]}`
		}
		return `{"type":"taskItem","attrs":{"checked":` + checked + `},"content":` + content + `]}`
	}
	doc := func(nodes string) string { return `{"type":"doc","schemaVersion":1,"content":[` + nodes + `]}` }
	for _, c := range []struct {
		name, doc   string
		total, done int
	}{
		{"empty", doc(``), 0, 0},
		{"no content", `{"type":"doc","schemaVersion":1}`, 0, 0},
		{"flat", doc(`{"type":"taskList","content":[` + item("true") + `,` + item("false") + `]}`), 2, 1},
		{"nested", doc(`{"type":"taskList","content":[` + item("false", item("true", item("true")), item("false")) + `]}`), 4, 2},
		{"in blockquote and table", doc(`{"type":"blockquote","content":[{"type":"taskList","content":[` + item("true") + `]}]},
			{"type":"table","content":[{"type":"tableRow","content":[{"type":"tableCell","content":[{"type":"taskList","content":[` + item("false") + `]}]}]}]}`), 2, 1},
		{"checked not boolean", doc(`{"type":"taskList","content":[` + item(`"true"`) + `,` + item("1") + `,{"type":"taskItem","content":[]},{"type":"taskItem","attrs":null}]}`), 4, 0},
		{"malformed content", doc(`"text",7,null,[],{"type":"taskList","content":"oops"},{"type":"paragraph","content":{"type":"taskItem"}},{"content":[` + item("true") + `]}`), 1, 1},
		{"type only in marks and attrs", doc(`{"type":"paragraph","content":[{"type":"text","text":"x","marks":[{"type":"taskItem","attrs":{"checked":true}}]}],"attrs":{"type":"taskItem"}}`), 0, 0},
		{"scalar document", `"taskItem"`, 0, 0},
	} {
		var total, done int
		if err := d.Owner.QueryRow(t.Context(), `SELECT schoty_checklist($1::jsonb, false), schoty_checklist($1::jsonb, true)`, c.doc).Scan(&total, &done); err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		if total != c.total || done != c.done {
			t.Errorf("%s: %d/%d, want %d/%d", c.name, done, total, c.done, c.total)
		}
	}
}

// V8-1: migration 00049 backfills checklist counts and references, keeps them inside one
// workspace, and rolls back.
func TestChecklistReferencesMigrationBackfillsAndRollsBack(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := t.Context()
	sqlDB := stdlib.OpenDBFromPool(d.Owner)
	defer sqlDB.Close()
	migrations, err := goose.NewProvider(goose.DialectPostgres, sqlDB, os.DirFS("migrations"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := migrations.DownTo(ctx, 48); err != nil {
		t.Fatal(err)
	}
	f := seed(t, d)
	var user uuid.UUID
	if err := d.Owner.QueryRow(ctx, `INSERT INTO users (email,email_normalized,display_name,webauthn_handle)
		VALUES ('author@example.test','author@example.test','Author',decode(repeat('33',32),'hex')) RETURNING id`).Scan(&user); err != nil {
		t.Fatal(err)
	}
	insert := func(workspace, project uuid.UUID, number int, description string) uuid.UUID {
		var id uuid.UUID
		if err := d.Owner.QueryRow(ctx, `INSERT INTO issues (org_id,project_id,number,title,description) VALUES ($1,$2,$3,'Issue',$4) RETURNING id`,
			workspace, project, number, description).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	ref := func(id string) string { return `{"type":"issueRef","attrs":{"id":"` + id + `","key":"K-1"}}` }
	para := func(nodes string) string {
		return `{"type":"doc","schemaVersion":1,"content":[{"type":"paragraph","content":[` + nodes + `]}]}`
	}
	target := insert(f.workspaceA, f.projA, 1, `{"type":"doc","schemaVersion":1,"content":[]}`)
	foreign := insert(f.workspaceB, f.projB, 1, `{"type":"doc","schemaVersion":1,"content":[]}`)
	source := insert(f.workspaceA, f.projA, 2, `{"type":"doc","schemaVersion":1,"content":[{"type":"taskList","content":[
		{"type":"taskItem","attrs":{"checked":true},"content":[{"type":"paragraph"},{"type":"taskList","content":[{"type":"taskItem","attrs":{"checked":false},"content":[{"type":"paragraph"}]}]}]}]},
		{"type":"paragraph","content":[`+ref(target.String())+`,`+ref(target.String())+`,`+ref(foreign.String())+`,`+ref(uuid.NewString())+`,`+ref("not-a-uuid")+`]}]}`)
	self := insert(f.workspaceA, f.projA, 3, para(ref("SELF")))
	if _, err := d.Owner.Exec(ctx, `UPDATE issues SET description = replace(description::text, 'SELF', id::text)::jsonb WHERE id = $1`, self); err != nil {
		t.Fatal(err)
	}
	var live, deleted uuid.UUID
	if err := d.Owner.QueryRow(ctx, `INSERT INTO issue_comments (org_id,issue_id,author_id,body) VALUES ($1,$2,$3,$4) RETURNING id`,
		f.workspaceA, self, user, para(ref(target.String()))).Scan(&live); err != nil {
		t.Fatal(err)
	}
	if err := d.Owner.QueryRow(ctx, `INSERT INTO issue_comments (org_id,issue_id,author_id,body,deleted_at) VALUES ($1,$2,$3,NULL,now()) RETURNING id`,
		f.workspaceA, source, user).Scan(&deleted); err != nil {
		t.Fatal(err)
	}

	if err := db.Migrate(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
	var total, done int
	if err := d.Owner.QueryRow(ctx, `SELECT checklist_total, checklist_done FROM issues WHERE id = $1`, source).Scan(&total, &done); err != nil || total != 2 || done != 1 {
		t.Fatalf("backfilled checklist %d/%d %v", done, total, err)
	}
	rows, err := d.Owner.Query(ctx, `SELECT source_issue_id, source_comment_id, target_issue_id FROM issue_references ORDER BY id`)
	if err != nil {
		t.Fatal(err)
	}
	type reference struct {
		Source  uuid.UUID
		Comment *uuid.UUID
		Target  uuid.UUID
	}
	refs, err := pgx.CollectRows(rows, pgx.RowToStructByPos[reference])
	if err != nil {
		t.Fatal(err)
	}
	// Duplicates, other workspaces, unknown and malformed ids, and self-references are left out.
	if len(refs) != 2 || refs[0].Source != source || refs[0].Comment != nil || refs[0].Target != target ||
		refs[1].Source != self || refs[1].Comment == nil || *refs[1].Comment != live || refs[1].Target != target {
		t.Fatalf("backfilled references %+v", refs)
	}

	// Composite keys: a reference across workspaces or to a comment of another issue fails.
	for _, q := range []struct {
		sql  string
		args []any
	}{
		{`INSERT INTO issue_references (workspace_id,source_issue_id,target_issue_id) VALUES ($1,$2,$3)`, []any{f.workspaceA, source, foreign}},
		{`INSERT INTO issue_references (workspace_id,source_issue_id,target_issue_id) VALUES ($1,$2,$3)`, []any{f.workspaceB, foreign, target}},
		{`INSERT INTO issue_references (workspace_id,source_issue_id,source_comment_id,target_issue_id) VALUES ($1,$2,$3,$4)`, []any{f.workspaceA, source, live, target}},
	} {
		if _, err := d.Owner.Exec(ctx, q.sql, q.args...); pgCode(err) != "23503" {
			t.Fatalf("%s %v: %v", q.sql, q.args, err)
		}
	}
	// RLS: another workspace sees and writes nothing.
	var seen int
	if err := db.InWorkspaceTx(ctx, d.App, f.workspaceB, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT count(*) FROM issue_references`).Scan(&seen)
	}); err != nil || seen != 0 {
		t.Fatalf("workspace B saw %d references: %v", seen, err)
	}
	err = db.InWorkspaceTx(ctx, d.App, f.workspaceB, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO issue_references (workspace_id,source_issue_id,target_issue_id) VALUES ($1,$2,$3)`, f.workspaceA, self, source)
		return err
	})
	if pgCode(err) != "42501" {
		t.Fatalf("cross-tenant insert: %v", err)
	}
	// Deleting a comment row cascades (the app deletes them when it soft-deletes).
	if _, err := d.Owner.Exec(ctx, `DELETE FROM issue_comments WHERE id = $1`, live); err != nil {
		t.Fatal(err)
	}
	if err := d.Owner.QueryRow(ctx, `SELECT count(*) FROM issue_references`).Scan(&seen); err != nil || seen != 1 {
		t.Fatalf("after comment delete %d %v", seen, err)
	}

	if _, err := migrations.DownTo(ctx, 48); err != nil {
		t.Fatal(err)
	}
	var columns, tables int
	if err := d.Owner.QueryRow(ctx, `SELECT (SELECT count(*) FROM information_schema.columns WHERE table_name = 'issues' AND column_name LIKE 'checklist%'),
		(SELECT count(*) FROM information_schema.tables WHERE table_name = 'issue_references')`).Scan(&columns, &tables); err != nil || columns != 0 || tables != 0 {
		t.Fatalf("after rollback: %d columns, %d tables, %v", columns, tables, err)
	}
	if err := db.Migrate(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
}

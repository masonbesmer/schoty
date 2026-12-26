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

// Migration 00067 (ADR 0097) turns open transitions off for every open workflow whose latest published version, or a
// version a project type is bound to, has a transition with a condition or a validator. Rule-free workflows, rules only
// in a draft or in an old unbound version, and workflows already closed stay as they were. Down changes nothing.
func TestOpenTransitionsRulesMigration(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := t.Context()
	sqlDB := stdlib.OpenDBFromPool(d.Owner)
	defer sqlDB.Close()
	migrations, err := goose.NewProvider(goose.DialectPostgres, sqlDB, os.DirFS("migrations"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := migrations.DownTo(ctx, 66); err != nil {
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
	project := id(`INSERT INTO projects (workspace_id, slug, key, name) VALUES ($1, 'pln', 'PLN', 'PLN') RETURNING id`, ws)
	const plain = `{"initialStatus": "todo", "statuses": [{"id": "todo", "name": "To do", "category": "todo", "color": "#475569"},
		{"id": "done", "name": "Done", "category": "done", "color": "#15803d"}], "transitions": [
		{"id": "00000000-0000-4000-8000-000000000001", "name": "Finish", "from": "todo", "to": "done"}]}`
	const validated = `{"initialStatus": "todo", "statuses": [{"id": "todo", "name": "To do", "category": "todo", "color": "#475569"},
		{"id": "done", "name": "Done", "category": "done", "color": "#15803d"}], "transitions": [
		{"id": "00000000-0000-4000-8000-000000000001", "name": "Finish", "from": "todo", "to": "done", "validator": {"kind": "approvals", "count": 1}}]}`
	const conditioned = `{"initialStatus": "todo", "statuses": [{"id": "todo", "name": "To do", "category": "todo", "color": "#475569"},
		{"id": "done", "name": "Done", "category": "done", "color": "#15803d"}], "transitions": [
		{"id": "00000000-0000-4000-8000-000000000001", "name": "Finish", "from": "todo", "to": "done", "condition": {"kind": "role", "role": "manager"}}]}`
	const explicitNull = `{"initialStatus": "todo", "statuses": [{"id": "todo", "name": "To do", "category": "todo", "color": "#475569"}],
		"transitions": [{"id": "00000000-0000-4000-8000-000000000001", "name": "Loop", "from": "todo", "to": "todo", "condition": null, "validator": null}]}`
	workflow := func(name string, open bool, draft *string, versions ...string) string {
		t.Helper()
		flow := id(`INSERT INTO workflows (workspace_id, name, latest_version, open_transitions, draft) VALUES ($1, $2, $3, $4, $5::jsonb) RETURNING id`,
			ws, name, len(versions), open, draft)
		for i, def := range versions {
			exec(`INSERT INTO workflow_versions (workspace_id, workflow_id, version, definition) VALUES ($1, $2, $3, $4)`, ws, flow, i+1, def)
		}
		return flow
	}
	draftRules := validated
	latestRules := workflow("Latest has rules", true, nil, plain, validated)
	conditionRules := workflow("Condition", true, nil, conditioned)
	ruleFree := workflow("Rule-free", true, nil, plain)
	nullRules := workflow("Explicit nulls", true, nil, explicitNull)
	onlyDraft := workflow("Rules only in the draft", true, &draftRules, plain)
	oldUnbound := workflow("Rules only in an old version", true, nil, validated, plain)
	oldBound := workflow("Rules in a bound old version", true, nil, validated, plain)
	closed := workflow("Already closed", false, nil, validated)
	exec(`UPDATE project_type_configs SET workflow_id = $3, workflow_version = 1 WHERE (workspace_id, project_id, type_key) = ($1, $2, 'task')`, ws, project, oldBound)

	revision := func(flow string) (bool, int64) {
		t.Helper()
		var open bool
		var rev int64
		if err := d.Owner.QueryRow(ctx, `SELECT open_transitions, revision FROM workflows WHERE id = $1`, flow).Scan(&open, &rev); err != nil {
			t.Fatal(err)
		}
		return open, rev
	}
	before := map[string]int64{}
	for _, flow := range []string{latestRules, conditionRules, ruleFree, nullRules, onlyDraft, oldUnbound, oldBound, closed} {
		_, before[flow] = revision(flow)
	}

	if err := db.Migrate(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		name string
		flow string
		open bool
	}{
		{"latest version has a validator", latestRules, false},
		{"latest version has a condition", conditionRules, false},
		{"bound old version has a validator", oldBound, false},
		{"rule-free", ruleFree, true},
		{"explicit null rules", nullRules, true},
		{"rules only in the draft", onlyDraft, true},
		{"rules only in an old unbound version", oldUnbound, true},
		{"already closed", closed, false},
	} {
		open, rev := revision(c.flow)
		changed := !c.open && c.flow != closed
		if open != c.open || (rev != before[c.flow]) != changed {
			t.Errorf("%s: open %v revision %d (was %d)", c.name, open, rev, before[c.flow])
		}
	}

	// Down changes nothing; Up again finds nothing left to close.
	if _, err := migrations.DownTo(ctx, 66); err != nil {
		t.Fatal(err)
	}
	if open, _ := revision(latestRules); open {
		t.Fatal("Down reopened a workflow")
	}
	if err := db.Migrate(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
}

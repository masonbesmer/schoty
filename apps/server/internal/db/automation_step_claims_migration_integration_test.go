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

// ADR 0131 (A10-1, A10-2): migration 00096 gives automation steps the job that claimed them and the
// canceled status; rolling back turns canceled steps into failed ones and drops the claims.
func TestAutomationStepClaimsMigration(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := t.Context()
	sqlDB := stdlib.OpenDBFromPool(d.Owner)
	defer sqlDB.Close()
	migrations, err := goose.NewProvider(goose.DialectPostgres, sqlDB, os.DirFS("migrations"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := migrations.DownTo(ctx, 95); err != nil {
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
	ws := id(`INSERT INTO workspaces (slug, name) VALUES ('ws', 'WS') RETURNING id`)
	owner := id(`INSERT INTO users (email, email_normalized, display_name, webauthn_handle)
		VALUES ('o@example.test', 'o@example.test', 'O', decode(repeat('46', 32), 'hex')) RETURNING id`)
	project := id(`INSERT INTO projects (workspace_id, slug, key, name) VALUES ($1, 'aut', 'AUT', 'AUT') RETURNING id`, ws)
	rule := id(`INSERT INTO automation_rules (workspace_id, project_id, name, draft, owner_id) VALUES ($1, $2, 'R', '{}', $3) RETURNING id`, ws, project, owner)
	id(`INSERT INTO automation_rule_versions (workspace_id, rule_id, number, definition, published_by) VALUES ($1, $2, 1, '{}', $3) RETURNING rule_id`, ws, rule, owner)
	run := id(`INSERT INTO automation_runs (workspace_id, rule_id, rule_version, trigger_key, trigger_type) VALUES ($1, $2, 1, 'k', 'webhook') RETURNING id`, ws, rule)
	insert := func(node, status string) error {
		_, err := d.Owner.Exec(ctx, `INSERT INTO automation_steps (workspace_id, run_id, node_id, status) VALUES ($1, $2, $3, $4)`, ws, run, node, status)
		return err
	}
	if err := insert("a", "canceled"); err == nil {
		t.Fatal("canceled accepted before the migration")
	}
	if err := insert("w", "waiting"); err != nil {
		t.Fatal(err)
	}
	if err := db.Migrate(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
	if err := insert("c", "canceled"); err != nil {
		t.Fatalf("canceled refused: %v", err)
	}
	if err := insert("x", "paused"); err == nil {
		t.Fatal("an unknown status was accepted")
	}
	if _, err := d.Owner.Exec(ctx, `UPDATE automation_steps SET job_id = 42 WHERE node_id = 'w'`); err != nil {
		t.Fatal(err)
	}

	if _, err := migrations.DownTo(ctx, 95); err != nil {
		t.Fatal(err)
	}
	if status := id(`SELECT status FROM automation_steps WHERE node_id = 'c'`); status != "failed" {
		t.Fatalf("rolled-back canceled step: %q", status)
	}
	if status := id(`SELECT status FROM automation_steps WHERE node_id = 'w'`); status != "waiting" {
		t.Fatalf("rolled-back waiting step: %q", status)
	}
	if err := db.Migrate(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
}

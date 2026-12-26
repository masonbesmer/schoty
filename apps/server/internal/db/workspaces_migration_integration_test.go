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

// Migration 00060 (ADR 0083) renames organizations to workspaces and rewrites the stored
// values that named them; data written before it survives under the new names.
func TestWorkspacesMigrationRenamesStoredValues(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := t.Context()
	sqlDB := stdlib.OpenDBFromPool(d.Owner)
	defer sqlDB.Close()
	migrations, err := goose.NewProvider(goose.DialectPostgres, sqlDB, os.DirFS("migrations"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := migrations.DownTo(ctx, 59); err != nil {
		t.Fatal(err)
	}
	var org, project, user uuid.UUID
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := d.Owner.Exec(ctx, q, args...); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	if err := d.Owner.QueryRow(ctx, `INSERT INTO organizations (slug, name) VALUES ('legacy', 'Legacy') RETURNING id`).Scan(&org); err != nil {
		t.Fatal(err)
	}
	if err := d.Owner.QueryRow(ctx, `INSERT INTO users (email, email_normalized, display_name, webauthn_handle)
		VALUES ('a@example.test', 'a@example.test', 'A', decode(repeat('33', 32), 'hex')) RETURNING id`).Scan(&user); err != nil {
		t.Fatal(err)
	}
	var team uuid.UUID
	if err := d.Owner.QueryRow(ctx, `INSERT INTO teams (org_id, slug, name) VALUES ($1, 'eng', 'Eng') RETURNING id`, org).Scan(&team); err != nil {
		t.Fatal(err)
	}
	if err := d.Owner.QueryRow(ctx, `INSERT INTO projects (org_id, owning_team_id, slug, key, name, visibility)
		VALUES ($1, $2, 'eng', 'ENG', 'Eng', 'organization') RETURNING id`, org, team).Scan(&project); err != nil {
		t.Fatal(err)
	}
	exec(`INSERT INTO audit_events (org_id, action, target_type, target_id) VALUES ($1, 'organization.updated', 'organization', $2), ($1, 'project.updated', 'project', $3)`, org, org.String(), project.String())
	exec(`INSERT INTO outbox_events (org_id, type, resource_type, resource_id, version) VALUES ($1, 'organization.updated', 'organization', $1, 2)`, org)
	exec(`INSERT INTO ai_budgets (org_id, scope, period, limit_minor, currency, created_by) VALUES ($1, 'org', 'monthly', 1000000, 'USD', $2)`, org, user)

	if err := db.Migrate(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
	var visibility, action, target, eventType, resource, scope string
	if err := d.Owner.QueryRow(ctx, `SELECT p.visibility, a.action, a.target_type, e.type, e.resource_type, b.scope
		FROM workspaces w
		JOIN projects p ON p.workspace_id = w.id
		JOIN audit_events a ON a.workspace_id = w.id AND a.target_id = w.id::text
		JOIN outbox_events e ON e.workspace_id = w.id
		JOIN ai_budgets b ON b.workspace_id = w.id
		WHERE w.id = $1`, org).Scan(&visibility, &action, &target, &eventType, &resource, &scope); err != nil {
		t.Fatal(err)
	}
	if visibility != "workspace" || action != "workspace.updated" || target != "workspace" || eventType != "workspace.updated" || resource != "workspace" || scope != "workspace" {
		t.Fatalf("after 00060: %q %q %q %q %q %q", visibility, action, target, eventType, resource, scope)
	}
	var untouched string
	if err := d.Owner.QueryRow(ctx, `SELECT action FROM audit_events WHERE target_id = $1::text`, project).Scan(&untouched); err != nil || untouched != "project.updated" {
		t.Fatalf("other audit actions: %q %v", untouched, err)
	}
	// The runtime role reads through the renamed row-level security setting.
	var n int
	if err := db.InWorkspaceTx(ctx, d.App, org, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT count(*) FROM projects`).Scan(&n)
	}); err != nil || n != 1 {
		t.Fatalf("scoped projects: %d %v", n, err)
	}
}

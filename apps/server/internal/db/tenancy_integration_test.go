//go:build integration

package db_test

import (
	"context"
	"os"
	"strings"
	"testing"

	"schoty/internal/db"
	"schoty/internal/db/dbtest"
	"schoty/internal/identity"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
)

func TestTenantAccessSchemaRejectsCrossWorkspaceRelationships(t *testing.T) {
	d := dbtest.New(t)
	f := seed(t, d)
	ctx := context.Background()
	var teamA, teamB, user uuid.UUID
	if err := d.Owner.QueryRow(ctx, `SELECT owning_team_id FROM projects WHERE id = $1`, f.projA).Scan(&teamA); err != nil {
		t.Fatal(err)
	}
	if err := d.Owner.QueryRow(ctx, `SELECT owning_team_id FROM projects WHERE id = $1`, f.projB).Scan(&teamB); err != nil {
		t.Fatal(err)
	}
	if err := d.Owner.QueryRow(ctx, `INSERT INTO users (email,email_normalized,display_name,webauthn_handle)
		VALUES ('fixture@example.test','fixture@example.test','Fixture',decode(repeat('11',32),'hex')) RETURNING id`).Scan(&user); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Owner.Exec(ctx, `INSERT INTO workspace_memberships (workspace_id,user_id,role) VALUES ($1,$2,'member')`, f.workspaceA, user); err != nil {
		t.Fatal(err)
	}
	inserts := []struct {
		query string
		args  []any
	}{
		{`UPDATE projects SET owning_team_id = $1 WHERE id = $2`, []any{teamB, f.projA}},
		{`INSERT INTO team_memberships (workspace_id,team_id,user_id,role) VALUES ($1,$2,$3,'lead')`, []any{f.workspaceB, teamB, user}},
		{`INSERT INTO project_grants (workspace_id,project_id,team_id,role) VALUES ($1,$2,$3,'viewer')`, []any{f.workspaceB, f.projB, teamA}},
		{`INSERT INTO project_grants (workspace_id,project_id,user_id,role) VALUES ($1,$2,$3,'viewer')`, []any{f.workspaceB, f.projB, user}},
	}
	for _, insert := range inserts {
		if _, err := d.Owner.Exec(ctx, insert.query, insert.args...); pgCode(err) != "23503" {
			t.Fatalf("%s: expected cross-workspace foreign key violation, got %v", insert.query, err)
		}
	}
	err := db.InWorkspaceTx(ctx, d.App, f.workspaceB, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO teams (workspace_id,slug,name) VALUES ($1,'cross-workspace','Other')`, f.workspaceA)
		return err
	})
	if pgCode(err) != "42501" {
		t.Fatalf("expected team RLS violation, got %v", err)
	}
	if err := db.InWorkspaceTx(ctx, d.App, f.workspaceA, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO audit_events (workspace_id,action) VALUES ($1,'fixture.created')`, f.workspaceA)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	var count int
	if err := d.App.QueryRow(ctx, `SELECT count(*) FROM audit_events`).Scan(&count); err != nil || count != 0 {
		t.Fatalf("unscoped runtime role saw %d tenant audit events: %v", count, err)
	}
	if err := db.InWorkspaceTx(ctx, d.App, f.workspaceB, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT count(*) FROM audit_events`).Scan(&count)
	}); err != nil || count != 0 {
		t.Fatalf("workspace B saw %d workspace A audit events: %v", count, err)
	}
}

func TestWorkspaceAccessMigrationPreservesExistingProjects(t *testing.T) {
	d := dbtest.New(t)
	ctx := context.Background()
	sqlDB := stdlib.OpenDBFromPool(d.Owner)
	defer sqlDB.Close()
	migrations, err := goose.NewProvider(goose.DialectPostgres, sqlDB, os.DirFS("migrations"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := migrations.DownTo(ctx, 3); err != nil {
		t.Fatal(err)
	}

	var workspace, project uuid.UUID
	if err := d.Owner.QueryRow(ctx, `INSERT INTO organizations (slug, name) VALUES ('prior-workspace','Prior Workspace') RETURNING id`).Scan(&workspace); err != nil {
		t.Fatal(err)
	}
	if err := d.Owner.QueryRow(ctx, `INSERT INTO projects (org_id, key, name) VALUES ($1,'ENG','Engineering') RETURNING id`, workspace).Scan(&project); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Owner.Exec(ctx, `INSERT INTO issues (org_id, project_id, number, title) VALUES ($1,$2,1,'Existing issue')`, workspace, project); err != nil {
		t.Fatal(err)
	}
	if err := db.MigrateFromAnyVersion(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
	var slug, team, visibility string
	var version int64
	if err := d.Owner.QueryRow(ctx, `
		SELECT p.slug, t.slug, p.visibility, p.version
		FROM projects p JOIN teams t ON t.workspace_id = p.workspace_id AND t.id = p.owning_team_id
		JOIN issues i ON i.workspace_id = p.workspace_id AND i.project_id = p.id
		WHERE p.id = $1 AND i.number = 1`, project).Scan(&slug, &team, &visibility, &version); err != nil {
		t.Fatal(err)
	}
	if slug != "eng" || team != "general" || visibility != "private" || version != 1 {
		t.Fatalf("upgraded project: %q %q %q %d", slug, team, visibility, version)
	}
	var count int
	if err := d.App.QueryRow(ctx, `SELECT count(*) FROM projects`).Scan(&count); err != nil || count != 0 {
		t.Fatalf("unscoped runtime role saw %d projects: %v", count, err)
	}
}

func TestWorkspaceInviteMigrationPreservesPendingInstanceInvites(t *testing.T) {
	d := dbtest.New(t)
	ctx := context.Background()
	sqlDB := stdlib.OpenDBFromPool(d.Owner)
	defer sqlDB.Close()
	migrations, err := goose.NewProvider(goose.DialectPostgres, sqlDB, os.DirFS("migrations"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := migrations.DownTo(ctx, 4); err != nil {
		t.Fatal(err)
	}

	// The schema is old, so the legacy rows are written directly (current queries expect
	// newer columns, such as users.kind from migration 00029).
	token, hash := identity.NewSecret()
	if _, err := d.Owner.Exec(ctx, `WITH owner AS (
		INSERT INTO users (email, email_normalized, display_name, is_instance_admin, webauthn_handle)
		VALUES ('owner@example.com', 'owner@example.com', 'Owner', true, sha256('legacy-owner'::bytea)) RETURNING id)
		INSERT INTO invites (token_hash, email_normalized, created_by, expires_at)
		SELECT $1, 'legacy@example.com', id, now() + interval '1 day' FROM owner`, hash); err != nil {
		t.Fatal(err)
	}
	if err := db.MigrateFromAnyVersion(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}

	legacy, err := identity.New(d.App).RedeemInvite(ctx, identity.Meta{}, token, "Legacy Invitee", "correct horse battery staple")
	if err != nil {
		t.Fatal(err)
	}
	var count int
	if err := d.Owner.QueryRow(ctx, "SELECT count(*) FROM workspace_memberships WHERE user_id=$1", legacy.User.ID).Scan(&count); err != nil || count != 0 {
		t.Fatalf("instance-only invite produced %d memberships: %v", count, err)
	}
}

func TestOutboxDispatchMigrationStagesExistingEvents(t *testing.T) {
	d := dbtest.New(t)
	ctx := t.Context()
	sqlDB := stdlib.OpenDBFromPool(d.Owner)
	defer sqlDB.Close()
	migrations, err := goose.NewProvider(goose.DialectPostgres, sqlDB, os.DirFS("migrations"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := migrations.DownTo(ctx, 5); err != nil {
		t.Fatal(err)
	}

	var workspace uuid.UUID
	if err := d.Owner.QueryRow(ctx, "INSERT INTO organizations (slug,name) VALUES ('legacy-workspace','Legacy') RETURNING id").Scan(&workspace); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Owner.Exec(ctx, `INSERT INTO outbox_events (org_id,type,resource_type,resource_id,version)
		VALUES ($1,'organization.created','organization',$1,1),($1,'organization.updated','organization',$1,2)`, workspace); err != nil {
		t.Fatal(err)
	}
	if err := db.MigrateFromAnyVersion(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
	if err := db.MigrateFromAnyVersion(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
	var versions []int64
	if err := db.InWorkspaceTx(ctx, d.App, workspace, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT array_agg(e.version ORDER BY d.position)
			FROM outbox_dispatches d JOIN outbox_events e ON (e.workspace_id,e.seq)=(d.workspace_id,d.event_seq)`).Scan(&versions)
	}); err != nil {
		t.Fatal(err)
	}
	if len(versions) != 2 || versions[0] != 1 || versions[1] != 2 {
		t.Fatalf("unexpected staged legacy versions: %v", versions)
	}
	var count int
	if err := d.App.QueryRow(ctx, "SELECT count(*) FROM outbox_dispatches").Scan(&count); err != nil || count != 0 {
		t.Fatalf("legacy dispatches were visible without scope: %d (%v)", count, err)
	}
}

func TestInstanceIdentitySurvivesMigrationAndSetup(t *testing.T) {
	d := dbtest.New(t)
	ctx := t.Context()
	sqlDB := stdlib.OpenDBFromPool(d.Owner)
	defer sqlDB.Close()
	migrations, err := goose.NewProvider(goose.DialectPostgres, sqlDB, os.DirFS("migrations"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := migrations.DownTo(ctx, 6); err != nil {
		t.Fatal(err)
	}
	if err := db.MigrateFromAnyVersion(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
	ids := identity.New(d.App)
	before, err := ids.InstanceID(ctx)
	if err != nil || before == uuid.Nil {
		t.Fatalf("instance identity after upgrade: %v", err)
	}
	token, err := ids.CreateSetupToken(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ids.Setup(ctx, identity.Meta{}, token, "upgrade@example.test", "Owner", "fixture password for upgrade"); err != nil {
		t.Fatal(err)
	}
	if err := db.MigrateFromAnyVersion(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
	after, err := identity.New(d.App).InstanceID(ctx)
	if err != nil || before != after {
		t.Fatalf("instance identity changed after setup or restart: %v", err)
	}
}

func TestIssueFoundationUpgradeBackfillsKeysAndCounters(t *testing.T) {
	d := dbtest.New(t)
	ctx := t.Context()
	sqlDB := stdlib.OpenDBFromPool(d.Owner)
	defer sqlDB.Close()
	migrations, err := goose.NewProvider(goose.DialectPostgres, sqlDB, os.DirFS("migrations"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := migrations.DownTo(ctx, 7); err != nil {
		t.Fatal(err)
	}
	f := seed(t, d)
	var legacy uuid.UUID
	if err := d.Owner.QueryRow(ctx, `INSERT INTO issues (org_id, project_id, number, title)
		VALUES ($1,$2,41,'Existing issue') RETURNING id`, f.workspaceA, f.projA).Scan(&legacy); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Owner.Exec(ctx, `UPDATE project_counters SET next_number = 90 WHERE project_id = $1`, f.projB); err != nil {
		t.Fatal(err)
	}
	if err := db.MigrateFromAnyVersion(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}

	var visible int
	if err := d.App.QueryRow(ctx, "SELECT count(*) FROM issue_aliases").Scan(&visible); err != nil || visible != 0 {
		t.Fatalf("unscoped alias count %d: %v", visible, err)
	}
	if err := db.InWorkspaceTx(ctx, d.App, f.workspaceB, func(tx pgx.Tx) error {
		var next int64
		if err := tx.QueryRow(ctx, "SELECT count(*) FROM issue_aliases").Scan(&visible); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, "SELECT next_number FROM project_counters WHERE project_id = $1", f.projB).Scan(&next); err != nil {
			return err
		}
		if visible != 0 || next != 90 {
			t.Fatalf("foreign alias visible or reserved counter overwritten: aliases=%d counter=%d", visible, next)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := db.InWorkspaceTx(ctx, d.App, f.workspaceA, func(tx pgx.Tx) error {
		var key, status, typeKey string
		var next int64
		var configs int
		if err := tx.QueryRow(ctx, `SELECT a.prefix || '-' || a.number, i.status, i.type_key, c.next_number,
				(SELECT count(*) FROM project_type_configs WHERE project_id = i.project_id)
			FROM issue_aliases a JOIN issues i ON (a.workspace_id,a.issue_id) = (i.workspace_id,i.id)
			JOIN project_counters c ON (i.workspace_id,i.project_id) = (c.workspace_id,c.project_id)
			WHERE i.id = $1`, legacy).Scan(&key, &status, &typeKey, &next, &configs); err != nil {
			return err
		}
		if key != "ENG-41" || status != "backlog" || typeKey != "task" || next != 42 || configs != 4 {
			t.Fatalf("unexpected issue upgrade: key=%s status=%s type=%s next=%d configs=%d", key, status, typeKey, next, configs)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func TestCustomFieldMigrationBackfillsTenantIssueTypes(t *testing.T) {
	d := dbtest.New(t)
	ctx := t.Context()
	sqlDB := stdlib.OpenDBFromPool(d.Owner)
	defer sqlDB.Close()
	migrations, err := goose.NewProvider(goose.DialectPostgres, sqlDB, os.DirFS("migrations"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := migrations.DownTo(ctx, 8); err != nil {
		t.Fatal(err)
	}
	f := seed(t, d)
	var existing uuid.UUID
	if err := d.Owner.QueryRow(ctx, `INSERT INTO issues (org_id, project_id, number, title, type_key)
		VALUES ($1,$2,10,'Existing issue','bug') RETURNING id`, f.workspaceA, f.projA).Scan(&existing); err != nil {
		t.Fatal(err)
	}
	if err := db.MigrateFromAnyVersion(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
	if err := db.InWorkspaceTx(ctx, d.App, f.workspaceA, func(tx pgx.Tx) error {
		var name string
		var active bool
		if err := tx.QueryRow(ctx, `SELECT t.name, p.active FROM issues i JOIN project_type_configs p
			  ON (i.workspace_id,i.project_id,i.type_key) = (p.workspace_id,p.project_id,p.type_key)
			JOIN workspace_issue_types t ON (t.workspace_id,t.key) = (p.workspace_id,p.type_key)
			WHERE i.id = $1`, existing).Scan(&name, &active); err != nil {
			return err
		}
		if name != "Bug" || !active {
			t.Fatalf("pre-upgrade issue lost its type: name=%s active=%t", name, active)
		}
		var count int
		if err := tx.QueryRow(ctx, "SELECT count(*) FROM workspace_issue_types").Scan(&count); err != nil {
			return err
		}
		if count != 4 {
			t.Fatalf("expected four tenant-scoped templates, got %d", count)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func TestIssueGraphMigrationPreservesIssuesAndConstrainsReferences(t *testing.T) {
	d := dbtest.New(t)
	ctx := t.Context()
	sqlDB := stdlib.OpenDBFromPool(d.Owner)
	defer sqlDB.Close()
	migrations, err := goose.NewProvider(goose.DialectPostgres, sqlDB, os.DirFS("migrations"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := migrations.DownTo(ctx, 9); err != nil {
		t.Fatal(err)
	}
	f := seed(t, d)
	var root, foreign uuid.UUID
	for _, item := range []struct {
		workspace, project uuid.UUID
		id                 *uuid.UUID
	}{{f.workspaceA, f.projA, &root}, {f.workspaceB, f.projB, &foreign}} {
		if err := d.Owner.QueryRow(ctx, `INSERT INTO issues (org_id, project_id, number, title)
			VALUES ($1,$2,1,'Existing issue') RETURNING id`, item.workspace, item.project).Scan(item.id); err != nil {
			t.Fatal(err)
		}
	}
	if err := db.MigrateFromAnyVersion(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
	if err := db.InWorkspaceTx(ctx, d.App, f.workspaceA, func(tx pgx.Tx) error {
		var parent *uuid.UUID
		if err := tx.QueryRow(ctx, "SELECT parent_id FROM issues WHERE id=$1", root).Scan(&parent); err != nil {
			return err
		}
		if parent != nil {
			t.Fatal("pre-upgrade issue was not preserved as a root")
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		statement string
		state     string
		args      []any
	}{
		{`UPDATE issues SET parent_id = $1 WHERE id = $1`, "23514", []any{root}},
		{`UPDATE issues SET parent_id = $2 WHERE id = $1`, "23503", []any{root, foreign}},
		{`INSERT INTO issue_relations (workspace_id,kind,from_issue_id,to_issue_id) VALUES ($1,'blocks',$2,$3)`, "23503", []any{f.workspaceA, root, foreign}},
	} {
		err := db.InWorkspaceTx(ctx, d.App, f.workspaceA, func(tx pgx.Tx) error {
			_, err := tx.Exec(ctx, tc.statement, tc.args...)
			return err
		})
		if pgCode(err) != tc.state {
			t.Fatalf("graph constraint should return %s, got %v", tc.state, err)
		}
	}
}

func TestSearchMigrationBackfillsAuthoredTextAndPreservesLegacyViews(t *testing.T) {
	d := dbtest.New(t)
	ctx := t.Context()
	sqlDB := stdlib.OpenDBFromPool(d.Owner)
	defer sqlDB.Close()
	migrations, err := goose.NewProvider(goose.DialectPostgres, sqlDB, os.DirFS("migrations"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := migrations.DownTo(ctx, 12); err != nil {
		t.Fatal(err)
	}
	f := seed(t, d)
	var issue, view uuid.UUID
	if err := d.Owner.QueryRow(ctx, `INSERT INTO issues (org_id,project_id,number,title,description)
		VALUES ($1,$2,1,'Existing issue','{"version":1,"type":"doc","content":[{"type":"paragraph","content":[
			{"type":"text","text":"Authored words","marks":[{"type":"link","attrs":{"href":"https://example.test/ignored"}}]},
			{"type":"issueRef","attrs":{"key":"SECRET-1","label":"Hidden reference"}}]}]}') RETURNING id`,
		f.workspaceA, f.projA).Scan(&issue); err != nil {
		t.Fatal(err)
	}
	if err := d.Owner.QueryRow(ctx, `INSERT INTO saved_views (org_id,name) VALUES ($1,'Legacy board') RETURNING id`, f.workspaceA).Scan(&view); err != nil {
		t.Fatal(err)
	}
	if err := db.MigrateFromAnyVersion(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Owner.Exec(ctx, `INSERT INTO issues (workspace_id,project_id,number,title)
		SELECT $1,$2,n,'Filler '||n FROM generate_series(2, 3000) n`, f.workspaceA, f.projA); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Owner.Exec(ctx, "VACUUM (ANALYZE) issues"); err != nil {
		t.Fatal(err)
	}
	if err := db.InWorkspaceTx(ctx, d.App, f.workspaceA, func(tx pgx.Tx) error {
		var body string
		if err := tx.QueryRow(ctx, "SELECT search_text FROM issues WHERE id=$1", issue).Scan(&body); err != nil {
			return err
		}
		if body != "Authored words" {
			t.Fatalf("unexpected backfilled search text %q", body)
		}
		var owner *uuid.UUID
		var name string
		if err := tx.QueryRow(ctx, "SELECT owner_id,name FROM saved_views WHERE id=$1", view).Scan(&owner, &name); err != nil {
			return err
		}
		if owner != nil || name != "Legacy board" {
			t.Fatal("migration modified legacy board ownership or name")
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	// Probe index eligibility separately from runtime RLS. PostgreSQL may leave
	// non-leakproof search predicates as filters when security quals apply.
	plan, err := d.Owner.Query(ctx, `EXPLAIN SELECT id FROM issues WHERE workspace_id=$1 AND project_id=$2 AND deleted_at IS NULL AND (
		schoty_issue_search(title,search_text) @@ websearch_to_tsquery('simple','Authored')
		OR lower(title) % 'exsting' OR lower(title) LIKE '%isting%' ESCAPE '!')`, f.workspaceA, f.projA)
	if err != nil {
		t.Fatal(err)
	}
	lines, err := pgx.CollectRows(plan, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	explanation := strings.Join(lines, "\n")
	for _, index := range []string{"issues_search_vector", "issues_title_trgm"} {
		if !strings.Contains(explanation, index) {
			t.Fatalf("expected %s in fixture query plan:\n%s", index, explanation)
		}
	}
}

func TestBoardMigrationKeepsProofRanksAndRollsBack(t *testing.T) {
	d := dbtest.New(t)
	ctx := t.Context()
	sqlDB := stdlib.OpenDBFromPool(d.Owner)
	defer sqlDB.Close()
	migrations, err := goose.NewProvider(goose.DialectPostgres, sqlDB, os.DirFS("migrations"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := migrations.DownTo(ctx, 13); err != nil {
		t.Fatal(err)
	}
	f := seed(t, d)
	var issue, other, view uuid.UUID
	if err := d.Owner.QueryRow(ctx, `INSERT INTO issues (org_id,project_id,number,title) VALUES ($1,$2,1,'Ranked'),($1,$2,2,'Other') RETURNING id`,
		f.workspaceA, f.projA).Scan(&issue); err != nil {
		t.Fatal(err)
	}
	if err := d.Owner.QueryRow(ctx, `SELECT id FROM issues WHERE org_id=$1 AND number=2`, f.workspaceA).Scan(&other); err != nil {
		t.Fatal(err)
	}
	if err := d.Owner.QueryRow(ctx, `INSERT INTO saved_views (org_id,name) VALUES ($1,'Proof') RETURNING id`, f.workspaceA).Scan(&view); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Owner.Exec(ctx, `INSERT INTO board_ranks (org_id,view_id,issue_id,rank) VALUES ($1,$2,$3,'V')`, f.workspaceA, view, issue); err != nil {
		t.Fatal(err)
	}
	if err := db.MigrateFromAnyVersion(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Owner.Exec(ctx, `INSERT INTO board_ranks (workspace_id,view_id,issue_id,rank) VALUES ($1,$2,$3,'V')`, f.workspaceA, view, other); pgCode(err) != "23505" {
		t.Fatalf("proof ranks lost uniqueness without a column: %v", err)
	}
	var column uuid.UUID
	if err := d.Owner.QueryRow(ctx, `INSERT INTO board_columns (workspace_id,view_id,name,position) VALUES ($1,$2,'Doing',0) RETURNING id`,
		f.workspaceA, view).Scan(&column); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Owner.Exec(ctx, `INSERT INTO board_ranks (workspace_id,view_id,issue_id,column_id,rank) VALUES ($1,$2,$3,$4,'V')`, f.workspaceA, view, other, column); err != nil {
		t.Fatalf("same key in a column conflicted with the proof rank: %v", err)
	}
	if _, err := d.Owner.Exec(ctx, `INSERT INTO column_status_mappings (workspace_id,view_id,column_id,project_id,type_key,status) VALUES ($1,$2,$3,$4,'task','backlog')`,
		f.workspaceA, uuid.New(), column, f.projA); pgCode(err) != "23503" {
		t.Fatalf("mapping accepted a column of another view: %v", err)
	}
	if _, err := migrations.DownTo(ctx, 13); err != nil {
		t.Fatal(err)
	}
	var ranks int
	if err := d.Owner.QueryRow(ctx, `SELECT count(*) FROM board_ranks WHERE view_id=$1 AND issue_id=$2 AND rank='V'`, view, issue).Scan(&ranks); err != nil || ranks != 1 {
		t.Fatalf("rollback dropped proof rank: %d %v", ranks, err)
	}
}

// V4-8 L6: rolling back service identities leaves service users without memberships or
// grants, so after the next upgrade they are not disabled persons holding roles.
func TestServiceIdentityRollbackRemovesServiceUsersAccess(t *testing.T) {
	d := dbtest.New(t)
	ctx := t.Context()
	f := seed(t, d)
	var team, bot uuid.UUID
	if err := d.Owner.QueryRow(ctx, `SELECT owning_team_id FROM projects WHERE id = $1`, f.projA).Scan(&team); err != nil {
		t.Fatal(err)
	}
	if err := d.Owner.QueryRow(ctx, `INSERT INTO users (email,email_normalized,display_name,webauthn_handle,kind)
		VALUES ('bot@service.invalid','bot@service.invalid','Bot',decode(repeat('22',32),'hex'),'service') RETURNING id`).Scan(&bot); err != nil {
		t.Fatal(err)
	}
	for _, q := range []struct {
		sql  string
		args []any
	}{
		{`INSERT INTO workspace_memberships (workspace_id,user_id,role) VALUES ($1,$2,'member')`, []any{f.workspaceA, bot}},
		{`INSERT INTO team_memberships (workspace_id,team_id,user_id,role) VALUES ($1,$2,$3,'member')`, []any{f.workspaceA, team, bot}},
		{`INSERT INTO project_grants (workspace_id,project_id,user_id,role) VALUES ($1,$2,$3,'contributor')`, []any{f.workspaceA, f.projA, bot}},
		{`INSERT INTO service_identities (workspace_id,user_id,created_by) VALUES ($1,$2,$2)`, []any{f.workspaceA, bot}},
	} {
		if _, err := d.Owner.Exec(ctx, q.sql, q.args...); err != nil {
			t.Fatalf("%s: %v", q.sql, err)
		}
	}
	sqlDB := stdlib.OpenDBFromPool(d.Owner)
	defer sqlDB.Close()
	migrations, err := goose.NewProvider(goose.DialectPostgres, sqlDB, os.DirFS("migrations"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := migrations.DownTo(ctx, 28); err != nil {
		t.Fatal(err)
	}
	if err := db.MigrateFromAnyVersion(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
	var memberships, grants, teams int
	var kind, status string
	if err := d.Owner.QueryRow(ctx, `SELECT (SELECT count(*) FROM workspace_memberships WHERE user_id = $1), (SELECT count(*) FROM project_grants WHERE user_id = $1),
		(SELECT count(*) FROM team_memberships WHERE user_id = $1), kind, status FROM users WHERE id = $1`, bot).Scan(&memberships, &grants, &teams, &kind, &status); err != nil {
		t.Fatal(err)
	}
	if memberships != 0 || grants != 0 || teams != 0 || status != "disabled" {
		t.Fatalf("after rollback and upgrade: %d memberships, %d grants, %d teams, %s %s", memberships, grants, teams, kind, status)
	}
}

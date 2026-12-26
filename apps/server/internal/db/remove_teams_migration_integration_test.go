//go:build integration

package db_test

import (
	"context"
	"os"
	"slices"
	"testing"

	"schoty/internal/access"
	"schoty/internal/db"
	"schoty/internal/db/dbtest"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
)

// teamEra is access.Project.EffectiveRole as it was with teams (before ADR 0083).
func teamEra(workspaceRole, owningTeamRole, direct string, teamGrants []string, visible, grantsOnly bool) access.ProjectRole {
	rank := func(r string) int {
		return slices.Index([]string{"viewer", "guest-commenter", "contributor", "manager"}, r) + 1
	}
	switch {
	case grantsOnly:
		if direct == "viewer" || direct == "contributor" {
			return access.ProjectRole(direct)
		}
		return ""
	case workspaceRole == "guest":
		if direct == "viewer" || direct == "guest-commenter" {
			return access.ProjectRole(direct)
		}
		return ""
	case workspaceRole == "owner" || workspaceRole == "admin" || owningTeamRole == "lead":
		return access.Manager
	}
	best := direct
	for _, g := range teamGrants {
		if rank(g) > rank(best) {
			best = g
		}
	}
	switch {
	case rank(best) > 0:
		return access.ProjectRole(best)
	case owningTeamRole == "member":
		return access.Contributor
	case visible:
		return access.Viewer
	}
	return ""
}

// roles returns every member's effective role on every project, keyed "user/project".
func roles(t *testing.T, ctx context.Context, owner *pgxpool.Pool, teams bool) map[string]access.ProjectRole {
	t.Helper()
	q := `SELECT m.user_id::text, p.id::text, m.role, p.visibility = 'workspace',
		COALESCE(d.role, ''), EXISTS (SELECT FROM plugin_installs pi WHERE pi.workspace_id = m.workspace_id AND pi.user_id = m.user_id),
		'', '{}'::text[]
		FROM workspace_memberships m JOIN projects p ON p.workspace_id = m.workspace_id
		LEFT JOIN project_grants d ON d.workspace_id = p.workspace_id AND d.project_id = p.id AND d.user_id = m.user_id`
	if teams {
		q = `SELECT m.user_id::text, p.id::text, m.role, p.visibility = 'workspace',
		COALESCE(d.role, ''), EXISTS (SELECT FROM plugin_installs pi WHERE pi.workspace_id = m.workspace_id AND pi.user_id = m.user_id),
		COALESCE(own.role, ''),
		ARRAY(SELECT g.role FROM project_grants g JOIN team_memberships tm ON tm.workspace_id = g.workspace_id AND tm.team_id = g.team_id
		      WHERE g.workspace_id = p.workspace_id AND g.project_id = p.id AND tm.user_id = m.user_id)
		FROM workspace_memberships m JOIN projects p ON p.workspace_id = m.workspace_id
		LEFT JOIN team_memberships own ON own.workspace_id = p.workspace_id AND own.team_id = p.owning_team_id AND own.user_id = m.user_id
		LEFT JOIN project_grants d ON d.workspace_id = p.workspace_id AND d.project_id = p.id AND d.user_id = m.user_id`
	}
	rows, err := owner.Query(ctx, q)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	out := map[string]access.ProjectRole{}
	for rows.Next() {
		var user, project, role, direct, own string
		var visible, grantsOnly bool
		var teamGrants []string
		if err := rows.Scan(&user, &project, &role, &visible, &direct, &grantsOnly, &own, &teamGrants); err != nil {
			t.Fatal(err)
		}
		if teams {
			out[user+"/"+project] = teamEra(role, own, direct, teamGrants, visible, grantsOnly)
		} else {
			out[user+"/"+project] = access.Project{Workspace: access.Workspace{Active: true, Role: access.WorkspaceRole(role)},
				WorkspaceVisible: visible, UserGrant: access.ProjectRole(direct), GrantsOnly: grantsOnly}.EffectiveRole()
		}
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return out
}

// Migration 00062 (ADR 0083) turns team access into direct grants without changing
// anyone's effective role, notifies former team leads, makes team views personal and
// drops the teams; Down recreates the structure with one General team per workspace.
func TestRemoveTeamsMigration(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := t.Context()
	sqlDB := stdlib.OpenDBFromPool(d.Owner)
	defer sqlDB.Close()
	migrations, err := goose.NewProvider(goose.DialectPostgres, sqlDB, os.DirFS("migrations"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := migrations.DownTo(ctx, 61); err != nil {
		t.Fatal(err)
	}
	id := func(q string, args ...any) string {
		t.Helper()
		var v string
		if err := d.Owner.QueryRow(ctx, q+" RETURNING id::text", args...).Scan(&v); err != nil {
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
	user := func(name, role, status string) string {
		t.Helper()
		n++
		u := id(`INSERT INTO users (email, email_normalized, display_name, status, webauthn_handle)
			VALUES ($1, $1, $1, $2, decode(lpad(to_hex($3::int), 64, '0'), 'hex'))`, name+"@example.test", status, n)
		exec(`INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1, $2, $3)`, ws, u, role)
		return u
	}
	owner := user("owner", "owner", "active")
	adminLead := user("admin-lead", "admin", "active")
	lead := user("lead", "member", "active")
	member := user("member", "member", "active")
	override := user("override", "member", "active")
	crossTeam := user("cross-team", "member", "active")
	direct := user("direct", "member", "active")
	disabledLead := user("disabled-lead", "member", "disabled")
	guest := user("guest", "guest", "active")
	plugin := user("plugin", "member", "active")
	outsider := user("outsider", "member", "active")
	exec(`UPDATE users SET kind = 'service' WHERE id = $1`, plugin)
	exec(`INSERT INTO service_identities (workspace_id, user_id, created_by) VALUES ($1, $2, $3)`, ws, plugin, owner)
	token := id(`INSERT INTO api_tokens (workspace_id, user_id, name, prefix, token_hash, scopes, created_by)
		VALUES ($1, $2, 'plugin', 'schoty_pt_example', decode(repeat('44', 32), 'hex'), '{issues:read}', $3)`, ws, plugin, owner)
	exec(`INSERT INTO plugin_installs (workspace_id, plugin_id, manifest, scopes, events, grant_role, user_id, token_id, secret, created_by)
		VALUES ($1, 'example.plugin', '{}', '{issues:read}', '{}', 'viewer', $2, $3, decode(repeat('55', 32), 'hex'), $4)`, ws, plugin, token, owner)

	t1 := id(`INSERT INTO teams (workspace_id, slug, name) VALUES ($1, 'eng', 'Eng')`, ws)
	t2 := id(`INSERT INTO teams (workspace_id, slug, name) VALUES ($1, 'ops', 'Ops')`, ws)
	project := func(slug, key, team, visibility string) string {
		return id(`INSERT INTO projects (workspace_id, owning_team_id, slug, key, name, visibility) VALUES ($1, $2, $3, $4, $4, $5)`, ws, team, slug, key, visibility)
	}
	p1, p2 := project("eng", "ENG", t1, "private"), project("ops", "OPS", t2, "private")
	p3, p4 := project("lab", "LAB", t2, "private"), project("wiki", "WIKI", t2, "workspace")
	for _, m := range [][3]string{
		{t1, lead, "lead"}, {t1, member, "member"}, {t1, override, "member"}, {t1, plugin, "member"}, {t1, guest, "member"},
		{t2, adminLead, "lead"}, {t2, crossTeam, "member"}, {t2, disabledLead, "lead"},
	} {
		exec(`INSERT INTO team_memberships (workspace_id, team_id, user_id, role) VALUES ($1, $2, $3, $4)`, ws, m[0], m[1], m[2])
	}
	// Team grants: Ops contributes to Eng's project, Eng views the lab.
	exec(`INSERT INTO project_grants (workspace_id, project_id, team_id, role) VALUES ($1, $2, $3, 'contributor'), ($1, $4, $5, 'viewer')`, ws, p1, t2, p3, t1)
	for _, g := range [][3]string{
		{p1, override, "viewer"},  // an explicit viewer grant overrode owning-team membership
		{p1, crossTeam, "viewer"}, // below Ops's team grant: the higher role wins
		{p2, direct, "contributor"}, {p1, guest, "viewer"}, {p1, plugin, "viewer"},
		{p4, member, "guest-commenter"}, // above workspace visibility
	} {
		exec(`INSERT INTO project_grants (workspace_id, project_id, user_id, role) VALUES ($1, $2, $3, $4)`, ws, g[0], g[1], g[2])
	}
	teamView := id(`INSERT INTO saved_views (workspace_id, name, owner_id, scope, team_id) VALUES ($1, 'Eng board', $2, 'team', $3)`, ws, lead, t1)
	exec(`INSERT INTO upgrade_notices (user_id, key) VALUES ($1, 'workspaces-2.0')`, adminLead)

	before := roles(t, ctx, d.Owner, true)
	var guestGrants, auditsBefore int
	if err := d.Owner.QueryRow(ctx, `SELECT count(*) FROM project_grants WHERE user_id = $1`, guest).Scan(&guestGrants); err != nil {
		t.Fatal(err)
	}
	if err := d.Owner.QueryRow(ctx, `SELECT count(*) FROM audit_events`).Scan(&auditsBefore); err != nil {
		t.Fatal(err)
	}

	if err := db.Migrate(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
	after := roles(t, ctx, d.Owner, false)
	if len(before) != 4*11 || len(after) != len(before) {
		t.Fatalf("compared %d and %d pairs", len(before), len(after))
	}
	for k, role := range before {
		if after[k] != role {
			t.Errorf("%s: %q before, %q after", k, role, after[k])
		}
	}
	// Spot checks on what the comparison covers.
	for _, c := range []struct {
		key  string
		want access.ProjectRole
	}{
		{lead + "/" + p1, access.Manager}, {member + "/" + p1, access.Contributor}, {override + "/" + p1, access.Viewer},
		{crossTeam + "/" + p1, access.Contributor}, {crossTeam + "/" + p3, access.Contributor}, {member + "/" + p3, access.Viewer},
		{disabledLead + "/" + p2, access.Manager}, {guest + "/" + p1, access.Viewer}, {guest + "/" + p2, ""},
		{plugin + "/" + p1, access.Viewer}, {outsider + "/" + p1, ""}, {outsider + "/" + p4, access.Viewer},
		{member + "/" + p4, access.GuestCommenter},
	} {
		if after[c.key] != c.want {
			t.Errorf("%s: %q, want %q", c.key, after[c.key], c.want)
		}
	}
	var grantsNow int
	if err := d.Owner.QueryRow(ctx, `SELECT count(*) FROM project_grants WHERE user_id = $1`, guest).Scan(&grantsNow); err != nil || grantsNow != guestGrants {
		t.Fatalf("guest grants %d, before %d (%v)", grantsNow, guestGrants, err)
	}
	var stored string
	if err := d.Owner.QueryRow(ctx, `SELECT role FROM project_grants WHERE user_id = $1 AND project_id = $2`, plugin, p1).Scan(&stored); err != nil || stored != "viewer" {
		t.Fatalf("plugin grant %q (%v)", stored, err)
	}

	// Every new or raised grant is audited with the reason, by the system.
	var converted, audited int
	if err := d.Owner.QueryRow(ctx, `SELECT
		(SELECT count(*) FROM audit_events WHERE action = 'project.grant_created' AND details->>'reason' = 'adr-0083'
		   AND actor_user_id IS NULL AND workspace_id = $1 AND target_type = 'project'),
		(SELECT count(*) FROM audit_events) - $2`, ws, auditsBefore).Scan(&audited, &converted); err != nil {
		t.Fatal(err)
	}
	var raised string
	if err := d.Owner.QueryRow(ctx, `SELECT details->>'previousRole' FROM audit_events
		WHERE details->>'reason' = 'adr-0083' AND target_id = $1 AND details->>'userId' = $2`, p1, crossTeam).Scan(&raised); err != nil || raised != "viewer" {
		t.Fatalf("raised grant audit: %q (%v)", raised, err)
	}
	if audited == 0 || audited != converted {
		t.Fatalf("%d adr-0083 audit rows of %d new rows", audited, converted)
	}
	var auditedGrants int
	if err := d.Owner.QueryRow(ctx, `SELECT count(*) FROM project_grants g WHERE EXISTS (SELECT FROM audit_events a
		WHERE a.details->>'reason' = 'adr-0083' AND a.target_id = g.project_id::text AND a.details->>'userId' = g.user_id::text
		AND a.details->>'role' = g.role)`).Scan(&auditedGrants); err != nil || auditedGrants != audited {
		t.Fatalf("%d grants match %d audit rows (%v)", auditedGrants, audited, err)
	}

	// Former leads who are active get the notice once; members and disabled leads do not.
	var noticed []string
	rows, err := d.Owner.Query(ctx, `SELECT u.display_name FROM upgrade_notices n JOIN users u ON u.id = n.user_id WHERE n.key = 'workspaces-2.0' ORDER BY 1`)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			t.Fatal(err)
		}
		noticed = append(noticed, name)
	}
	if want := []string{"admin-lead@example.test", "lead@example.test"}; !slices.Equal(noticed, want) {
		t.Fatalf("notices %v, want %v", noticed, want)
	}

	// The team view is its owner's personal view.
	var scope, viewOwner string
	if err := d.Owner.QueryRow(ctx, `SELECT scope, owner_id::text FROM saved_views WHERE id = $1`, teamView).Scan(&scope, &viewOwner); err != nil ||
		scope != "personal" || viewOwner != lead {
		t.Fatalf("team view: %q %q (%v)", scope, viewOwner, err)
	}
	var leftovers int
	if err := d.Owner.QueryRow(ctx, `SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public'
		AND (table_name IN ('teams', 'team_memberships') OR column_name IN ('team_id', 'owning_team_id'))`).Scan(&leftovers); err != nil || leftovers != 0 {
		t.Fatalf("%d team columns left (%v)", leftovers, err)
	}
	if _, err := d.Owner.Exec(ctx, `INSERT INTO saved_views (workspace_id, name, owner_id, scope) VALUES ($1, 'x', $2, 'team')`, ws, lead); err == nil {
		t.Fatal("team scope still accepted")
	}

	// Down recreates the structure: one General team per workspace owns its projects, and
	// the converted grants keep everyone's access. Up again converts nothing more.
	if _, err := migrations.DownTo(ctx, 61); err != nil {
		t.Fatal(err)
	}
	var unowned, general int
	if err := d.Owner.QueryRow(ctx, `SELECT (SELECT count(*) FROM projects WHERE owning_team_id IS NULL),
		(SELECT count(*) FROM teams WHERE workspace_id = $1 AND slug = 'general')`, ws).Scan(&unowned, &general); err != nil || unowned != 0 || general != 1 {
		t.Fatalf("after Down: %d unowned projects, %d General teams (%v)", unowned, general, err)
	}
	for k, role := range roles(t, ctx, d.Owner, true) {
		if before[k] != role {
			t.Errorf("after Down %s: %q, before %q", k, role, before[k])
		}
	}
	if err := db.Migrate(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
	var again int
	if err := d.Owner.QueryRow(ctx, `SELECT count(*) FROM audit_events WHERE details->>'reason' = 'adr-0083'`).Scan(&again); err != nil || again != audited {
		t.Fatalf("Up again wrote %d conversion audits, first time %d (%v)", again, audited, err)
	}
	for k, role := range roles(t, ctx, d.Owner, false) {
		if before[k] != role {
			t.Errorf("after Down and Up %s: %q, before %q", k, role, before[k])
		}
	}
}

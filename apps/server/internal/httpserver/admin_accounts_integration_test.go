//go:build integration

package httpserver_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/netip"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"schoty/internal/db/dbtest"
	"schoty/internal/httpserver"
)

// auditRows returns the details of an action's audit rows about target ("" for any), oldest first.
func auditRows(t *testing.T, d *dbtest.DB, action, target string) []string {
	t.Helper()
	rows, err := d.Owner.Query(t.Context(), `SELECT details::text FROM audit_events WHERE action = $1 AND ($2 = '' OR target_id = $2) ORDER BY occurred_at, id`, action, target)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var details string
		if err := rows.Scan(&details); err != nil {
			t.Fatal(err)
		}
		out = append(out, details)
	}
	return out
}

func inviteIDs(t *testing.T, c *client, workspace string) []string {
	t.Helper()
	list, _ := workspaceRequest(t, c, 200, "GET", workspace+"/invites", nil, nil)
	out := []string{}
	for _, item := range list["items"].([]any) {
		out = append(out, item.(map[string]any)["id"].(string))
	}
	return out
}

func expireRecentAuth(t *testing.T, d *dbtest.DB, user string) {
	t.Helper()
	if _, err := d.Owner.Exec(t.Context(), `UPDATE sessions SET recent_auth_at = now() - interval '1 hour' WHERE user_id = $1`, user); err != nil {
		t.Fatal(err)
	}
}

// Renewing an invitation (ADR 0180) has the checks of sending one: a manager of the workspace with authority over the
// role and a recent sign-in. The old token stops working, the new one works, and both steps are audited.
func TestRenewWorkspaceInvite(t *testing.T) {
	t.Parallel()
	d, owner, a, b, _ := bootMembershipServer(t)
	anon := &client{t: t, srv: owner.srv}
	admin, adminID := registerWorkspaceMember(t, owner, a, "admin@example.test", "admin")
	member, _ := registerWorkspaceMember(t, owner, a, "member@example.test", "member")
	outsider, _ := registerWorkspaceMember(t, owner, b, "outsider@example.test", "admin")
	oldToken, id := issueWorkspaceInvite(t, owner, a, "new@example.test", "member")
	_, forAdmins := issueWorkspaceInvite(t, owner, a, "boss@example.test", "admin")

	renew := func(c *client, want int, workspace, invite string) map[string]any {
		t.Helper()
		out, _ := workspaceRequest(t, c, want, "POST", workspace+"/invites/"+invite+"/renew", nil, sameOrigin)
		return out
	}
	renew(anon, 401, a, id)
	renew(member, 403, a, id)
	renew(outsider, 404, a, id)
	renew(owner, 404, b, id)
	if out := renew(admin, 403, a, forAdmins); out["code"] != "forbidden" {
		t.Fatalf("admin renewed an admin's invitation: %v", out)
	}
	workspaceRequest(t, admin, 403, "POST", a+"/invites/"+id+"/renew", nil, nil) // no Origin
	expireRecentAuth(t, d, adminID)
	if out := renew(admin, 403, a, id); out["code"] != "recent_auth_required" {
		t.Fatalf("stale session: %v", out)
	}
	workspaceRequest(t, admin, 204, "POST", "/api/v4/auth/reauthenticate", map[string]string{"password": workspaceFixturePassword}, sameOrigin)

	// An expired invitation stays in the list and can be renewed, but not redeemed.
	if _, err := d.Owner.Exec(t.Context(), `UPDATE workspace_invites SET expires_at = now() - interval '1 minute' WHERE id = $1`, id); err != nil {
		t.Fatal(err)
	}
	if ids := inviteIDs(t, admin, a); !slices.Contains(ids, id) {
		t.Fatal("the expired invitation left the list")
	}
	workspaceRequest(t, anon, 400, "POST", a+"/invites/redeem", signupInvite(oldToken), sameOrigin)

	fresh := renew(admin, 201, a, id)
	invite := fresh["invite"].(map[string]any)
	newID := invite["id"].(string)
	expires, _ := time.Parse(time.RFC3339, invite["expiresAt"].(string))
	if newID == id || invite["email"] != "new@example.test" || invite["role"] != "member" || invite["createdBy"] != adminID || invite["createdByName"] != "Invitee" ||
		time.Until(expires) < 6*24*time.Hour {
		t.Fatalf("renewed %v", fresh)
	}
	if ids := inviteIDs(t, admin, a); slices.Contains(ids, id) || !slices.Contains(ids, newID) {
		t.Fatal("the list keeps the replaced invitation")
	}
	renew(admin, 404, a, id)
	workspaceRequest(t, anon, 400, "POST", a+"/invites/redeem", signupInvite(oldToken), sameOrigin)
	workspaceRequest(t, anon, 201, "POST", a+"/invites/redeem", signupInvite(fresh["token"].(string)), sameOrigin)
	renew(admin, 404, a, newID)
	if got := auditRows(t, d, "workspace.invite_revoked", id); !slices.Equal(got, []string{`{"role": "member", "reason": "renewed"}`}) {
		t.Fatalf("audit of the old one: %v", got)
	}
	if got := auditRows(t, d, "workspace.invite_created", newID); !slices.Equal(got, []string{`{"role": "member", "replaces": "` + id + `"}`}) {
		t.Fatalf("audit of the new one: %v", got)
	}
	if got := auditRows(t, d, "workspace.invite_redeemed", newID); !slices.Equal(got, []string{`{"role": "member"}`}) {
		t.Fatalf("audit of the redemption: %v", got)
	}
}

// Losing authority revokes only the invitations the new role could not send, and each is audited (ADR 0010, ADR 0180).
func TestDemotionRevokesWhatTheRoleCannotSend(t *testing.T) {
	t.Parallel()
	d, owner, a, _, _ := bootMembershipServer(t)
	second, secondID := registerWorkspaceMember(t, owner, a, "second@example.test", "admin")
	change := func(role string) {
		t.Helper()
		workspaceRequest(t, owner, 200, "PATCH", a+"/members/"+secondID, map[string]string{"role": role}, workspacePrecondition(workspaceVersion(t, owner, a)))
	}
	change("owner")
	_, asAdmin := issueWorkspaceInvite(t, second, a, "x-admin@example.test", "admin")
	_, asMember := issueWorkspaceInvite(t, second, a, "x-member@example.test", "member")
	_, others := issueWorkspaceInvite(t, owner, a, "y@example.test", "admin")

	change("admin")
	if ids := inviteIDs(t, owner, a); slices.Contains(ids, asAdmin) || !slices.Contains(ids, asMember) || !slices.Contains(ids, others) {
		t.Fatalf("after owner to admin: %v", ids)
	}
	if got := auditRows(t, d, "workspace.invite_revoked", asAdmin); !slices.Equal(got, []string{`{"role": "admin", "reason": "issuer_role_changed"}`}) {
		t.Fatalf("audit: %v", got)
	}
	workspaceRequest(t, owner, 204, "DELETE", a+"/members/"+secondID, nil, workspacePrecondition(workspaceVersion(t, owner, a)))
	if ids := inviteIDs(t, owner, a); slices.Contains(ids, asMember) || !slices.Contains(ids, others) {
		t.Fatalf("after removal: %v", ids)
	}
	if got := auditRows(t, d, "workspace.invite_revoked", asMember); !slices.Equal(got, []string{`{"role": "member", "reason": "issuer_removed"}`}) {
		t.Fatalf("audit: %v", got)
	}
}

// Everybody may leave, with a recent sign-in; the last active owner may not, nor step down, also when two owners go at the
// same moment or one goes while an administrator disables the other (ADR 0010).
func TestLeavingKeepsAnOwner(t *testing.T) {
	t.Parallel()
	d, owner, a, _, ownerID := bootMembershipServer(t)
	guest, guestID := registerWorkspaceMember(t, owner, a, "guest@example.test", "guest")
	other, otherID := registerWorkspaceMember(t, owner, a, "other@example.test", "admin")
	tag := func() map[string]string { return workspacePrecondition(workspaceVersion(t, owner, a)) }
	workspaceRequest(t, guest, 403, "DELETE", a+"/members/"+otherID, nil, tag())
	expireRecentAuth(t, d, guestID)
	if out, _ := workspaceRequest(t, guest, 403, "DELETE", a+"/members/"+guestID, nil, tag()); out["code"] != "recent_auth_required" {
		t.Fatalf("stale leave: %v", out)
	}
	workspaceRequest(t, guest, 204, "POST", "/api/v4/auth/reauthenticate", map[string]string{"password": workspaceFixturePassword}, sameOrigin)
	workspaceRequest(t, guest, 204, "DELETE", a+"/members/"+guestID, nil, tag())
	workspaceRequest(t, guest, 404, "GET", a, nil, nil)

	for _, method := range []string{"DELETE", "PATCH"} {
		var body map[string]string
		if method == "PATCH" {
			body = map[string]string{"role": "member"}
		}
		if out, _ := workspaceRequest(t, owner, 409, method, a+"/members/"+ownerID, body, tag()); out["code"] != "last_owner" {
			t.Fatalf("%s of the last owner: %v", method, out)
		}
	}

	activeOwners := func() int {
		return count(t, d, `SELECT count(*) FROM workspace_memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = $1 AND m.role = 'owner' AND u.status = 'active'`, leafID(a))
	}
	appoint := func() {
		t.Helper()
		if _, err := d.Owner.Exec(t.Context(), `UPDATE users SET status = 'active' WHERE id = $1`, otherID); err != nil {
			t.Fatal(err)
		}
		for _, id := range []string{ownerID, otherID} {
			if _, err := d.Owner.Exec(t.Context(), `INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1, $2, 'owner')
				ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = 'owner'`, leafID(a), id); err != nil {
				t.Fatal(err)
			}
		}
	}
	version := func() string {
		var v int64
		if err := d.Owner.QueryRow(t.Context(), `SELECT version FROM workspaces WHERE id = $1`, leafID(a)).Scan(&v); err != nil {
			t.Fatal(err)
		}
		return fmt.Sprintf(`"%d"`, v)
	}
	together := func(first, second func() int) []int {
		var wg sync.WaitGroup
		out := make([]int, 2)
		wg.Go(func() { out[0] = first() })
		wg.Go(func() { out[1] = second() })
		wg.Wait()
		return out
	}
	// Each retries a stale version once, as the web does, so that only the owner rule can refuse.
	leave := func(c *client, id, method, body string) func() int {
		return func() int {
			code := 412
			for range 5 {
				if code != 412 {
					break
				}
				code, _, _ = c.do(method, a+"/members/"+id, body, workspacePrecondition(version()))
			}
			return code
		}
	}
	for range 5 {
		appoint()
		codes := together(leave(owner, ownerID, "DELETE", ""), leave(other, otherID, "PATCH", `{"role":"admin"}`))
		if slices.Sort(codes); codes[0] >= 300 || codes[1] != 409 || activeOwners() != 1 {
			t.Fatalf("two owners at once: %v, %d left", codes, activeOwners())
		}
	}
	disable := func() int {
		code, _, _ := owner.do("PATCH", "/api/v4/admin/users/"+otherID, `{"status":"disabled"}`, sameOrigin)
		return code
	}
	for range 5 {
		appoint()
		codes := together(leave(owner, ownerID, "DELETE", ""), disable)
		if activeOwners() != 1 {
			t.Fatalf("leaving while the other owner is disabled: %v, %d left", codes, activeOwners())
		}
	}
}

// The audit log names what its events are about under the rules for actors, and never from the stored row (ADR 0180).
func TestAuditTargetNames(t *testing.T) {
	t.Parallel()
	d, owner, a, b, _ := bootMembershipServer(t)
	member, memberID := registerWorkspaceMember(t, owner, a, "member@example.test", "member")
	project := createProjectFixture(t, owner, a, "eng", "ENG", "Engineering")
	_, pending := issueWorkspaceInvite(t, owner, a, "pending@example.test", "guest")
	personal, _ := issueRequest(t, owner, 201, "POST", a+"/views", fieldObject{"name": "Only mine", "scope": "personal", "query": fieldObject{}}, "", "view-1")
	names := func(c *client, path, target string) []any {
		t.Helper()
		page, _ := workspaceRequest(t, c, 200, "GET", path, nil, nil)
		out := []any{}
		for _, item := range page["items"].([]any) {
			if row := item.(map[string]any); row["targetId"] == target {
				out = append(out, row["targetName"])
			}
		}
		if len(out) == 0 {
			t.Fatalf("no event about %s", target)
		}
		return out
	}
	log := a + "/audit-events?limit=200"
	for target, want := range map[string]any{memberID: "Invitee", leafID(project): "ENG Engineering", pending: "pending@example.test", personal["id"].(string): nil} {
		for _, name := range names(owner, log, target) {
			if name != want {
				t.Errorf("%s: named %v, want %v", target, name, want)
			}
		}
	}
	workspaceRequest(t, member, 403, "GET", log, nil, nil)
	workspaceRequest(t, owner, 204, "DELETE", a+"/members/"+memberID, nil, workspacePrecondition(workspaceVersion(t, owner, a)))
	for _, name := range names(owner, log, memberID) {
		if name != nil {
			t.Fatalf("a former member is named: %v", name)
		}
	}
	workspaceRequest(t, owner, 204, "DELETE", b, nil, sameOrigin)
	workspaceRequest(t, owner, 204, "POST", "/api/v4/admin/workspaces/"+leafID(b)+"/purge", nil, sameOrigin)
	if got := auditRows(t, d, "workspace.purged", leafID(b)); len(got) != 1 || got[0] != `{"name": "Second Workspace", "slug": "second-workspace", "placeholderAccounts": 0}` {
		t.Fatalf("purge record: %v", got)
	}
	// The addresses of people stay out of what is stored.
	if n := count(t, d, `SELECT count(*) FROM audit_events WHERE details::text LIKE '%@example%'`); n != 0 {
		t.Fatalf("%d events store an address", n)
	}
}

// One event for each change of a workspace's settings, saying what changed, and none for no change.
func TestWorkspaceUpdateIsAuditedOnce(t *testing.T) {
	t.Parallel()
	d, owner, a, _, _ := bootMembershipServer(t)
	if _, err := d.Owner.Exec(t.Context(), `UPDATE sessions SET second_factor = true`); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Owner.Exec(t.Context(), `INSERT INTO totp_factors (user_id, secret_enc, confirmed_at) SELECT id, '\x00', now() FROM users WHERE is_instance_admin`); err != nil {
		t.Fatal(err)
	}
	current, _ := workspaceRequest(t, owner, 200, "GET", a, nil, nil)
	name := current["name"].(string)
	patch := func(body fieldObject) {
		t.Helper()
		issueRequest(t, owner, 200, "PATCH", a, body, workspaceVersion(t, owner, a), "")
	}
	events := func() int {
		return count(t, d, `SELECT count(*) FROM outbox_events WHERE type = 'workspace.updated' AND workspace_id = $1`, leafID(a))
	}
	patch(fieldObject{"name": name})
	if got := auditRows(t, d, "workspace.updated", leafID(a)); len(got) != 0 || events() != 0 {
		t.Fatalf("no change: %v", got)
	}
	patch(fieldObject{"name": name, "requireTwoFactor": true})
	if got := auditRows(t, d, "workspace.updated", leafID(a)); len(got) != 0 || len(auditRows(t, d, "workspace.two_factor_policy_changed", leafID(a))) != 1 || events() != 1 {
		t.Fatalf("policy change: %v, %d events", got, events())
	}
	patch(fieldObject{"name": "Renamed"})
	if got := auditRows(t, d, "workspace.updated", leafID(a)); len(got) != 1 || got[0] != `{"name": {"to": "Renamed", "from": "`+name+`"}}` || events() != 2 {
		t.Fatalf("rename: %v, %d events", got, events())
	}
}

// A refused sign-in is audited without an actor and about the account it was for. The answer, and what it takes to get it,
// say nothing about whether that account exists.
func TestRefusedSignInNamesTheAccountInTheAuditOnly(t *testing.T) {
	t.Parallel()
	d, owner, a, _, _ := bootMembershipServer(t)
	_, memberID := registerWorkspaceMember(t, owner, a, "member@example.test", "member")
	anon := &client{t: t, srv: owner.srv}
	try := func(want int, email string) map[string]any {
		t.Helper()
		out, _ := workspaceRequest(t, anon, want, "POST", "/api/v4/auth/login", map[string]string{"email": email, "password": "not the password"}, sameOrigin)
		delete(out, "requestId")
		delete(out, "instance")
		return out
	}
	known, unknown := try(401, "member@example.test"), try(401, "nobody@example.test")
	if fmt.Sprint(known) != fmt.Sprint(unknown) {
		t.Fatalf("answers differ: %v and %v", known, unknown)
	}
	for range 4 {
		try(401, "member@example.test")
	}
	limited := try(429, "member@example.test")
	if limited["code"] != "rate_limited" {
		t.Fatalf("limit: %v", limited)
	}
	for action, want := range map[string]int{"auth.login_failed": 5, "auth.login_rate_limited": 1} {
		if n := count(t, d, `SELECT count(*) FROM audit_events WHERE action = $1 AND actor_user_id IS NULL AND target_type = 'user' AND target_id = $2 AND client_ip IS NOT NULL`, action, memberID); n != want {
			t.Fatalf("%s about the account: %d", action, n)
		}
	}
	if got := auditRows(t, d, "auth.login_failed", ""); len(got) != 6 || got[1] != `{"account": "unknown"}` {
		t.Fatalf("unknown account: %v", got)
	}
	page, _ := workspaceRequest(t, owner, 200, "GET", "/api/v4/admin/audit-events?action=auth.login_rate", nil, nil)
	if row := page["items"].([]any)[0].(map[string]any); row["actorId"] != nil || row["targetName"] != "Invitee" {
		t.Fatalf("instance log: %v", row)
	}
}

// A recovery token of a disabled account changes nothing and stays usable; without a valid token nobody learns that the
// account is disabled, or exists (QA P21-006).
func TestResetOfADisabledAccount(t *testing.T) {
	t.Parallel()
	d, owner, a, _, _ := bootMembershipServer(t)
	_, memberID := registerWorkspaceMember(t, owner, a, "member@example.test", "member")
	anon := &client{t: t, srv: owner.srv}
	const next = "another long password"
	setStatus := func(status string) {
		t.Helper()
		workspaceRequest(t, owner, 204, "PATCH", "/api/v4/admin/users/"+memberID, map[string]string{"status": status}, sameOrigin)
	}
	reset := func(want int, token string) string {
		t.Helper()
		out, _ := workspaceRequest(t, anon, want, "POST", "/api/v4/auth/password-reset", map[string]string{"token": token, "password": next}, sameOrigin)
		code, _ := out["code"].(string)
		return code
	}
	login := func(want int, password string) string {
		t.Helper()
		out, _ := workspaceRequest(t, anon, want, "POST", "/api/v4/auth/login", map[string]string{"email": "member@example.test", "password": password}, sameOrigin)
		code, _ := out["code"].(string)
		return code
	}
	setStatus("disabled")
	issued, _ := workspaceRequest(t, owner, 201, "POST", "/api/v4/admin/users/"+memberID+"/password-reset", nil, sameOrigin)
	token := issued["token"].(string)
	if code := reset(400, strings.Repeat("x", 43)); code != "invalid_token" {
		t.Fatalf("a made-up token: %s", code)
	}
	if code := reset(403, token); code != "account_disabled" {
		t.Fatalf("disabled account: %s", code)
	}
	if code := login(401, workspaceFixturePassword); code != "invalid_credentials" {
		t.Fatalf("sign-in names the reason: %s", code)
	}
	if n := count(t, d, `SELECT count(*) FROM audit_events WHERE action = 'password.reset'`); n != 0 {
		t.Fatal("the refused reset is audited as done")
	}
	setStatus("active")
	reset(204, token)
	login(200, next)
	if code := reset(400, token); code != "invalid_token" {
		t.Fatalf("reused token: %s", code)
	}
}

// admin.user_updated says what changed; an update that changes nothing records nothing. The people list marks the
// disabled accounts imports made (ADR 0181).
func TestAdminUserUpdateDetailsAndPlaceholders(t *testing.T) {
	t.Parallel()
	d, owner, a, _, _ := bootMembershipServer(t)
	member, memberID := registerWorkspaceMember(t, owner, a, "member@example.test", "member")
	path := "/api/v4/admin/users/" + memberID
	issueRequest(t, member, 403, "PATCH", path, fieldObject{"displayName": "Me"}, "", "")
	issueRequest(t, owner, 204, "PATCH", path, fieldObject{"displayName": "Invitee", "email": "member@example.test", "status": "active", "isInstanceAdmin": false}, "", "")
	issueRequest(t, owner, 204, "PATCH", path, fieldObject{"displayName": "New Name", "status": "active", "isInstanceAdmin": false}, "", "")
	issueRequest(t, owner, 204, "PATCH", path, fieldObject{"status": "disabled", "isInstanceAdmin": true}, "", "")
	want := []string{`{"name": true}`, `{"status": {"to": "disabled", "from": "active"}, "instance_admin": {"to": true, "from": false}}`}
	if got := auditRows(t, d, "admin.user_updated", memberID); !slices.Equal(got, want) {
		t.Fatalf("details %v", got)
	}

	placeholder := func() any {
		t.Helper()
		page, _ := issueRequest(t, owner, 200, "GET", "/api/v4/admin/users", nil, "", "")
		for _, item := range page["items"].([]any) {
			if row := item.(map[string]any); row["id"] == memberID {
				return row["importPlaceholder"]
			}
		}
		t.Fatal("not listed")
		return nil
	}
	if placeholder() != false {
		t.Fatal("a person is marked as a placeholder")
	}
	if _, err := d.Owner.Exec(t.Context(), `UPDATE users SET is_instance_admin = false WHERE id = $1`, memberID); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Owner.Exec(t.Context(), `UPDATE users SET import_workspaces = ARRAY[$2::uuid] WHERE id = $1`, memberID, leafID(a)); err != nil {
		t.Fatal(err)
	}
	if placeholder() != true {
		t.Fatal("the placeholder is not marked")
	}
	issueRequest(t, owner, 204, "PATCH", path, fieldObject{"status": "active"}, "", "")
	if placeholder() != false {
		t.Fatal("an activated account is still marked")
	}
}

// Instance invitations page like other lists, for instance administrators only.
func TestInstanceInvitesPage(t *testing.T) {
	t.Parallel()
	_, owner, a, _, _ := bootMembershipServer(t)
	member, _ := registerWorkspaceMember(t, owner, a, "member@example.test", "admin")
	for i := range 3 {
		workspaceRequest(t, owner, 201, "POST", "/api/v4/admin/invites", map[string]string{"email": fmt.Sprintf("n%d@example.test", i)}, sameOrigin)
	}
	workspaceRequest(t, member, 403, "GET", "/api/v4/admin/invites?limit=2", nil, nil)
	workspaceRequest(t, owner, 400, "GET", "/api/v4/admin/invites?cursor=nope", nil, nil)
	first, _ := workspaceRequest(t, owner, 200, "GET", "/api/v4/admin/invites?limit=2", nil, nil)
	rest, _ := workspaceRequest(t, owner, 200, "GET", "/api/v4/admin/invites?limit=2&cursor="+first["nextCursor"].(string), nil, nil)
	emails := []string{}
	for _, item := range append(first["items"].([]any), rest["items"].([]any)...) {
		emails = append(emails, item.(map[string]any)["email"].(string))
	}
	if !slices.Equal(emails, []string{"n2@example.test", "n1@example.test", "n0@example.test"}) || rest["nextCursor"] != nil {
		t.Fatalf("pages: %v", emails)
	}
}

// `optional` turns only "nobody is signed in" into 204; everything else answers as before (QA P01-023).
func TestOptionalSession(t *testing.T) {
	t.Parallel()
	_, owner, _, _, _ := bootMembershipServer(t)
	anon := &client{t: t, srv: owner.srv}
	for _, path := range []string{"/api/v4/me", "/api/v4/me/preferences"} {
		if out, _ := workspaceRequest(t, anon, 401, "GET", path, nil, nil); out["code"] != "unauthenticated" {
			t.Fatalf("%s: %v", path, out)
		}
		workspaceRequest(t, anon, 401, "GET", path+"?optional=false", nil, nil)
		if out, res := workspaceRequest(t, anon, 204, "GET", path+"?optional=true", nil, nil); len(out) != 0 || res.Header.Get("Cache-Control") != "no-store" {
			t.Fatalf("%s: %v %v", path, out, res.Header)
		}
		workspaceRequest(t, &client{t: t, srv: owner.srv, cookie: "__Host-schoty=made-up"}, 204, "GET", path+"?optional=true", nil, nil)
		workspaceRequest(t, owner, 200, "GET", path+"?optional=true", nil, nil)
	}
	workspaceRequest(t, owner, 400, "GET", "/api/v4/me/sessions?optional=true", nil, nil)
}

// The reviewer is told what would stop deliveries as the endpoint's host resolves now; the review itself still passes, and
// nothing about the addresses is shown.
func TestPluginReviewWarnsAboutTheEndpoint(t *testing.T) {
	t.Parallel()
	recv := startReceiver(t)
	cfg := pluginConfig(recv, "allowed.test")
	cfg.Lookup = func(_ context.Context, host string) ([]netip.Addr, error) {
		return map[string][]netip.Addr{
			"private.test": {netip.MustParseAddr("10.1.2.3"), netip.MustParseAddr("::ffff:192.168.1.1")},
			"mixed.test":   {netip.MustParseAddr("10.1.2.3"), netip.MustParseAddr("93.184.215.14")},
			"allowed.test": {netip.MustParseAddr("10.1.2.3")},
		}[host], nil
	}
	_, owner, workspace, _, _ := bootServer(t, httpserver.Deps{Plugins: cfg})
	for host, want := range map[string]any{"private.test": "private_address", "mixed.test": nil, "allowed.test": nil, "gone.test": "host_not_found"} {
		review, _ := issueRequest(t, owner, 200, "POST", workspace+"/plugins/review", fieldObject{"manifest": testManifest("https://"+host+"/hook", []string{"issues:read"}, []string{"issue.created"})}, "", "")
		raw, _ := json.Marshal(review)
		if review["endpointWarning"] != want || strings.Contains(string(raw), "10.1.2.3") {
			t.Errorf("%s: %v, want %v", host, review["endpointWarning"], want)
		}
	}
}

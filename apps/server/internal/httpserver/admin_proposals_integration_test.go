//go:build integration

package httpserver_test

import (
	"encoding/base32"
	"strings"
	"testing"
)

// A17-3: a change to a project the caller can only view says which role to ask for;
// everything else forbidden keeps the generic text.
func TestViewOnlyProjectAnswer(t *testing.T) {
	t.Parallel()
	_, owner, a, _, _ := bootMembershipServer(t)
	member, _ := registerWorkspaceMember(t, owner, a, "member@example.com", "member")
	viewer, viewerID := registerWorkspaceMember(t, owner, a, "viewer@example.com", "member")
	shared := createProjectFixture(t, owner, a, "shared", "SHARED", "Shared")
	workspaceRequest(t, owner, 200, "PATCH", shared, map[string]string{"visibility": "workspace"}, workspacePrecondition(workspaceVersion(t, owner, shared)))
	private := createProjectFixture(t, owner, a, "private", "PRIV", "Private")
	grantFixture(t, owner, private, viewerID, "viewer")
	const title = "You can view this project. Ask a project manager for contributor access."
	for _, c := range []struct {
		name    string
		actor   *client
		project string
	}{{"member through workspace visibility", member, shared}, {"viewer grant", viewer, private}} {
		t.Run(c.name, func(t *testing.T) {
			issue, response := issueRequest(t, owner, 201, "POST", a+"/issues", map[string]any{"projectId": leafID(c.project), "title": "Read only"}, "", "create-"+leafID(c.project))
			body, _ := issueRequest(t, c.actor, 403, "PATCH", a+"/issues/"+issue["id"].(string), map[string]any{"title": "Changed"}, response.Header.Get("ETag"), "")
			if body["code"] != "forbidden" || body["title"] != title {
				t.Fatalf("view-only answer: %v", body)
			}
		})
	}
	// Creating a project is not a project change: the generic answer stays.
	body, _ := workspaceRequest(t, member, 403, "POST", a+"/projects", map[string]string{"slug": "denied", "key": "DENIED", "name": "Denied"}, sameOrigin)
	if body["title"] == title {
		t.Fatal("a workspace-level refusal used the project text")
	}
}

// ADR 0102 (A02-7, A01-8): counting and replacing recovery codes, renaming a passkey and signing
// out every other session, with their refusals.
func TestAccountSecuritySelfService(t *testing.T) {
	t.Parallel()
	d, owner, a, _, ownerID := bootMembershipServer(t)
	member, _ := registerWorkspaceMember(t, owner, a, "member@example.com", "member")
	ctx := t.Context()
	remaining := func(c *client) float64 {
		out, _ := workspaceRequest(t, c, 200, "GET", "/api/v4/me/recovery-codes", nil, nil)
		return out["remaining"].(float64)
	}
	if remaining(owner) != 0 {
		t.Fatal("codes counted without an authenticator")
	}
	if out, _ := workspaceRequest(t, owner, 409, "POST", "/api/v4/me/recovery-codes", nil, sameOrigin); out["code"] != "totp_state" {
		t.Fatalf("regenerate without an authenticator: %v", out)
	}
	enrolled, _ := workspaceRequest(t, owner, 201, "POST", "/api/v4/me/totp", nil, sameOrigin)
	secret, err := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(enrolled["secret"].(string))
	if err != nil {
		t.Fatal(err)
	}
	confirmed, _ := workspaceRequest(t, owner, 200, "POST", "/api/v4/me/totp/confirm", map[string]string{"code": totpNow(secret)}, sameOrigin)
	first := confirmed["recoveryCodes"].([]any)
	if remaining(owner) != 10 {
		t.Fatal("ten codes expected after enrolling")
	}
	recover := func(code string, want int) *client {
		c := loginAs(t, owner, "owner@example.com")
		status, out, res := c.do("POST", "/api/v4/auth/recovery", mustJSON(t, map[string]string{"code": code}), sameOrigin)
		if status != want {
			t.Fatalf("recovery sign-in: %d %v", status, out)
		}
		c.cookie = strings.SplitN(res.Header.Get("Set-Cookie"), ";", 2)[0]
		return c
	}
	laptop := recover(first[0].(string), 200)
	if remaining(laptop) != 9 {
		t.Fatal("a used code still counted")
	}

	// Replacing needs a session that signed in with a second factor, and a recent sign-in.
	if _, err := d.Owner.Exec(ctx, "UPDATE sessions SET second_factor = false WHERE user_id = $1 AND id <> (SELECT id FROM sessions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1)", ownerID); err != nil {
		t.Fatal(err)
	}
	if out, _ := workspaceRequest(t, owner, 403, "POST", "/api/v4/me/recovery-codes", nil, sameOrigin); out["code"] != "second_factor_required" {
		t.Fatalf("regenerate from a password-only session: %v", out)
	}
	// The client can tell beforehand whether the password will be asked (ADR 0181).
	if me, _ := workspaceRequest(t, laptop, 200, "GET", "/api/v4/me", nil, nil); me["recentAuthSeconds"].(float64) < 60 {
		t.Fatalf("after a sign-in: %v", me)
	}
	if _, err := d.Owner.Exec(ctx, "UPDATE sessions SET recent_auth_at = now() - interval '1 hour' WHERE user_id = $1", ownerID); err != nil {
		t.Fatal(err)
	}
	if me, _ := workspaceRequest(t, laptop, 200, "GET", "/api/v4/me", nil, nil); me["recentAuthSeconds"] != 0.0 {
		t.Fatalf("an hour after the sign-in: %v", me)
	}
	if out, _ := workspaceRequest(t, laptop, 403, "POST", "/api/v4/me/recovery-codes", nil, sameOrigin); out["code"] != "recent_auth_required" {
		t.Fatalf("regenerate without a recent sign-in: %v", out)
	}
	workspaceRequest(t, laptop, 204, "POST", "/api/v4/auth/reauthenticate", map[string]string{"password": workspaceFixturePassword}, sameOrigin)
	fresh, _ := workspaceRequest(t, laptop, 200, "POST", "/api/v4/me/recovery-codes", nil, sameOrigin)
	codes := fresh["recoveryCodes"].([]any)
	if len(codes) != 10 || remaining(laptop) != 10 || codes[0] == first[1] {
		t.Fatalf("new codes: %v", codes)
	}
	recover(first[1].(string), 400) // the old set stopped working
	phone := recover(codes[0].(string), 200)

	// Passkey names: own passkeys only.
	registerPasskey(t, laptop)
	keys, _ := workspaceRequest(t, laptop, 200, "GET", "/api/v4/me/passkeys", nil, nil)
	key := keys["items"].([]any)[0].(map[string]any)["id"].(string)
	workspaceRequest(t, laptop, 204, "PATCH", "/api/v4/me/passkeys/"+key, map[string]string{"name": "  Work laptop  "}, sameOrigin)
	keys, _ = workspaceRequest(t, laptop, 200, "GET", "/api/v4/me/passkeys", nil, nil)
	if name := keys["items"].([]any)[0].(map[string]any)["name"]; name != "Work laptop" {
		t.Fatalf("renamed passkey: %v", name)
	}
	// A rename needs a name of at most 100 characters; refusing it leaves the name (A02-10).
	if out, _ := workspaceRequest(t, laptop, 422, "PATCH", "/api/v4/me/passkeys/"+key, map[string]string{}, sameOrigin); out["code"] != "validation_failed" {
		t.Fatalf("rename without a name: %v", out)
	}
	if status, out, _ := laptop.do("PATCH", "/api/v4/me/passkeys/"+key, `{"name":null}`, sameOrigin); status != 422 || out["code"] != "validation_failed" {
		t.Fatalf("rename to null: %d %v", status, out)
	}
	workspaceRequest(t, laptop, 422, "PATCH", "/api/v4/me/passkeys/"+key, map[string]string{"name": strings.Repeat("n", 101)}, sameOrigin)
	// Nor may a blank one: spaces, tabs, ideographic spaces or invisible characters only (A02-15).
	for _, blank := range []string{"", "   ", "\t\n ", "\u3000\u3000", "\u200b\u200b"} {
		workspaceRequest(t, laptop, 422, "PATCH", "/api/v4/me/passkeys/"+key, map[string]string{"name": blank}, sameOrigin)
	}
	workspaceRequest(t, laptop, 204, "PATCH", "/api/v4/me/passkeys/"+key, map[string]string{"name": strings.Repeat("n", 100)}, sameOrigin)
	workspaceRequest(t, laptop, 204, "PATCH", "/api/v4/me/passkeys/"+key, map[string]string{"name": "  Work laptop  "}, sameOrigin)
	keys, _ = workspaceRequest(t, laptop, 200, "GET", "/api/v4/me/passkeys", nil, nil)
	if name := keys["items"].([]any)[0].(map[string]any)["name"]; name != "Work laptop" {
		t.Fatalf("renamed passkey after refusals: %v", name)
	}
	workspaceRequest(t, member, 404, "PATCH", "/api/v4/me/passkeys/"+key, map[string]string{"name": "Mine"}, sameOrigin)
	workspaceRequest(t, laptop, 404, "PATCH", "/api/v4/me/passkeys/not-base64!", map[string]string{"name": "x"}, sameOrigin)
	workspaceRequest(t, laptop, 404, "PATCH", "/api/v4/me/passkeys/AAAA", map[string]string{"name": "x"}, sameOrigin)

	// Sign out every other session at once: the owner's first session and the phone end, the laptop stays.
	out, _ := workspaceRequest(t, laptop, 200, "POST", "/api/v4/me/sessions/revoke-others", nil, sameOrigin)
	if out["revoked"].(float64) < 2 {
		t.Fatalf("revoked: %v", out)
	}
	workspaceRequest(t, owner, 401, "GET", "/api/v4/me", nil, nil)
	workspaceRequest(t, phone, 401, "GET", "/api/v4/me", nil, nil)
	workspaceRequest(t, laptop, 200, "GET", "/api/v4/me", nil, nil)
	workspaceRequest(t, member, 200, "GET", "/api/v4/me", nil, nil) // someone else's sessions are untouched
	sessions, _ := workspaceRequest(t, laptop, 200, "GET", "/api/v4/me/sessions", nil, nil)
	if len(sessions["items"].([]any)) != 1 {
		t.Fatalf("sessions left: %v", sessions["items"])
	}
	var audited int
	if err := d.Owner.QueryRow(ctx, `SELECT count(*) FROM audit_events WHERE actor_user_id = $1 AND action IN
		('mfa.recovery_codes_regenerated', 'passkey.renamed', 'auth.other_sessions_revoked')`, ownerID).Scan(&audited); err != nil || audited != 5 { // one regenerate, three renames, one revoke-others
		t.Fatalf("audit rows: %d %v", audited, err)
	}
	workspaceRequest(t, &client{t: t, srv: owner.srv}, 401, "POST", "/api/v4/me/sessions/revoke-others", nil, sameOrigin)
}

// ADR 0103 (A03-1, A03-10): a project manager who is not a workspace owner or admin sees whom they
// may grant (no email), and changes a grant's role in place with the project version.
func TestProjectGrantRoleInPlaceAndGrantableUsers(t *testing.T) {
	t.Parallel()
	d, owner, a, _, ownerID := bootMembershipServer(t)
	ctx := t.Context()
	manager, managerID := registerWorkspaceMember(t, owner, a, "manager@example.com", "member")
	viewer, viewerID := registerWorkspaceMember(t, owner, a, "viewer@example.com", "member")
	outsider, _ := registerWorkspaceMember(t, owner, a, "outsider@example.com", "member")
	_, guestID := registerWorkspaceMember(t, owner, a, "guest@example.com", "guest")
	project := createProjectFixture(t, owner, a, "private", "PRIV", "Private")
	grantFixture(t, owner, project, managerID, "manager")

	// The directory for managers: id, name and workspace role of every active member and guest.
	out, _ := workspaceRequest(t, manager, 200, "GET", project+"/grantable-users", nil, nil)
	roles := map[string]any{}
	for _, row := range out["items"].([]any) {
		person := row.(map[string]any)
		if _, ok := person["email"]; ok {
			t.Fatal("grantable users carry an email")
		}
		roles[person["id"].(string)] = person["role"]
	}
	if len(roles) != 5 || roles[guestID] != "guest" || roles[ownerID] != "owner" || roles[viewerID] != "member" {
		t.Fatalf("grantable users: %v", out["items"])
	}
	page, _ := workspaceRequest(t, manager, 200, "GET", project+"/grantable-users?limit=2", nil, nil)
	if len(page["items"].([]any)) != 2 || page["nextCursor"] == nil {
		t.Fatalf("first page: %v", page)
	}
	workspaceRequest(t, outsider, 404, "GET", project+"/grantable-users", nil, nil) // cannot see the project
	viewerGrant := grantFixture(t, manager, project, viewerID, "viewer")
	workspaceRequest(t, viewer, 403, "GET", project+"/grantable-users", nil, nil) // can see it, cannot manage it

	// Role change in place: version-checked, audited, and the person keeps access throughout.
	stale := workspaceVersion(t, manager, project)
	grant := func(c *client, want int, id, role, tag string) (map[string]any, string) {
		t.Helper()
		body, res := workspaceRequest(t, c, want, "PATCH", project+"/grants/"+id, map[string]string{"role": role}, workspacePrecondition(tag))
		return body, res.Header.Get("ETag")
	}
	changed, tag := grant(manager, 200, viewerGrant, "contributor", stale)
	if changed["role"] != "contributor" || changed["userId"] != viewerID || changed["id"] != viewerGrant || tag == stale || tag != workspaceVersion(t, manager, project) {
		t.Fatalf("changed grant: %v %s", changed, tag)
	}
	var details string
	if err := d.Owner.QueryRow(ctx, `SELECT details::text FROM audit_events WHERE action = 'project.grant_updated' AND target_id = $1`, leafID(project)).Scan(&details); err != nil ||
		details != `{"to": "contributor", "from": "viewer", "userId": "`+viewerID+`"}` {
		t.Fatalf("audit: %s %v", details, err)
	}
	body, _ := workspaceRequest(t, viewer, 200, "GET", project, nil, nil)
	if body["capabilities"].(map[string]any)["mutateIssues"] != true {
		t.Fatal("the new role did not apply")
	}
	if same, again := grant(manager, 200, viewerGrant, "contributor", tag); same["role"] != "contributor" || again != tag {
		t.Fatalf("same role changed the version: %s → %s", tag, again)
	}
	grant(manager, 412, viewerGrant, "viewer", stale)
	workspaceRequest(t, manager, 428, "PATCH", project+"/grants/"+viewerGrant, map[string]string{"role": "viewer"}, sameOrigin)
	grant(manager, 422, viewerGrant, "owner", tag)
	grant(manager, 404, leafID(project), "viewer", tag)
	grant(viewer, 403, viewerGrant, "manager", tag)
	guestGrant := grantFixture(t, manager, project, guestID, "viewer")
	tag = workspaceVersion(t, manager, project)
	if out, _ := grant(manager, 422, guestGrant, "contributor", tag); out["code"] != "ineligible_member" {
		t.Fatalf("guest promoted: %v", out)
	}
	grant(manager, 200, guestGrant, "guest-commenter", tag)
	if _, err := d.Owner.Exec(ctx, "UPDATE sessions SET recent_auth_at = now() - interval '1 hour' WHERE user_id = $1", managerID); err != nil {
		t.Fatal(err)
	}
	if out, _ := grant(manager, 403, viewerGrant, "viewer", workspaceVersion(t, manager, project)); out["code"] != "recent_auth_required" {
		t.Fatalf("without a recent sign-in: %v", out)
	}
}

// ADR 0104 (A03-13): the instance's workspace list says when and by whom a workspace was deleted,
// and forgets it on restore.
func TestAdminWorkspaceListNamesWhoDeleted(t *testing.T) {
	t.Parallel()
	_, owner, a, b, ownerID := bootMembershipServer(t)
	member, _ := registerWorkspaceMember(t, owner, a, "member@example.com", "member")
	row := func(id string) map[string]any {
		t.Helper()
		out, _ := workspaceRequest(t, owner, 200, "GET", "/api/v4/admin/workspaces", nil, nil)
		for _, item := range out["items"].([]any) {
			if w := item.(map[string]any); w["id"] == id {
				return w
			}
		}
		t.Fatalf("workspace %s not listed", id)
		return nil
	}
	id := leafID(b)
	if w := row(id); w["deletedAt"] != nil || w["deletedById"] != nil || w["deletedByName"] != nil {
		t.Fatalf("live workspace: %v", w)
	}
	workspaceRequest(t, owner, 204, "DELETE", b, nil, sameOrigin)
	if w := row(id); w["deletedAt"] == nil || w["deletedById"] != ownerID || w["deletedByName"] != "Owner" {
		t.Fatalf("deleted workspace: %v", w)
	}
	workspaceRequest(t, member, 403, "GET", "/api/v4/admin/workspaces", nil, nil)
	workspaceRequest(t, owner, 204, "POST", "/api/v4/admin/workspaces/"+id+"/restore", nil, sameOrigin)
	if w := row(id); w["deletedAt"] != nil || w["deletedById"] != nil {
		t.Fatalf("restored workspace: %v", w)
	}
}

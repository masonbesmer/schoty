//go:build integration

package httpserver_test

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"schoty/internal/attachment"
	"schoty/internal/httpserver"
	"schoty/internal/tenancy"
)

// Service identities and API tokens (V4-1, ADR 0044).
func TestServiceIdentitiesAndTokens(t *testing.T) {
	t.Parallel()
	d, owner, workspace, workspaceB, ownerID := bootServer(t, httpserver.Deps{})
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	member, memberID := registerWorkspaceMember(t, owner, workspace, "member@example.com", "member")
	grantFixture(t, owner, eng, memberID, "contributor")
	anon := &client{t: t, srv: owner.srv}

	// Only workspace owners and admins manage service identities.
	issueRequest(t, member, 403, "GET", workspace+"/service-identities", nil, "", "")
	issueRequest(t, member, 403, "POST", workspace+"/service-identities", fieldObject{"name": "Bot"}, "", "")
	issueRequest(t, owner, 422, "POST", workspace+"/service-identities", fieldObject{"name": " "}, "", "")
	bot, _ := issueRequest(t, owner, 201, "POST", workspace+"/service-identities", fieldObject{"name": "Build bot", "description": "CI"}, "", "")
	botID, email := bot["id"].(string), bot["email"].(string)
	if bot["active"] != true || !strings.HasSuffix(email, "@service.invalid") {
		t.Fatalf("service identity: %v", bot)
	}
	list, _ := issueRequest(t, owner, 200, "GET", workspace+"/service-identities", nil, "", "")
	if items := list["items"].([]any); len(items) != 1 {
		t.Fatalf("list: %v", list)
	}
	issueRequest(t, member, 403, "GET", workspace+"/service-identities/"+botID+"/tokens", nil, "", "")
	issueRequest(t, member, 403, "PATCH", workspace+"/service-identities/"+botID, fieldObject{"active": false}, `"1"`, "")
	issueRequest(t, owner, 404, "GET", workspaceB+"/service-identities/"+botID+"/tokens", nil, "", "")
	issueRequest(t, owner, 404, "GET", workspace+"/service-identities/"+memberID+"/tokens", nil, "", "")

	// It is an ordinary member (assignable, granted per project) whose role is fixed.
	members, _ := issueRequest(t, owner, 200, "GET", workspace+"/members", nil, "", "")
	found := false
	for _, m := range members["items"].([]any) {
		if m := m.(map[string]any); m["userId"] == botID {
			found = m["kind"] == "service" && m["role"] == "member"
		}
	}
	if !found {
		t.Fatalf("service identity among members: %v", members)
	}
	workspaceRequest(t, owner, 403, "PATCH", workspace+"/members/"+botID, map[string]string{"role": "admin"}, workspacePrecondition(workspaceVersion(t, owner, workspace)))
	workspaceRequest(t, owner, 403, "DELETE", workspace+"/members/"+botID, nil, workspacePrecondition(workspaceVersion(t, owner, workspace)))
	grantFixture(t, owner, eng, botID, "contributor")

	// It cannot sign in, have its password reset, or accept an invitation.
	if out, _ := workspaceRequest(t, anon, 401, "POST", "/api/v4/auth/login", map[string]string{"email": email, "password": workspaceFixturePassword}, sameOrigin); out["code"] != "invalid_credentials" {
		t.Fatalf("login: %v", out)
	}
	workspaceRequest(t, owner, 404, "POST", "/api/v4/admin/users/"+botID+"/password-reset", nil, sameOrigin)
	invite, _ := issueWorkspaceInvite(t, owner, workspaceB, email, "member")
	workspaceRequest(t, anon, 409, "POST", workspaceB+"/invites/redeem", signupInvite(invite), sameOrigin)

	// Creating a token needs recent authentication and is audited.
	tokens := workspace + "/service-identities/" + botID + "/tokens"
	if _, err := d.Owner.Exec(t.Context(), `UPDATE sessions SET recent_auth_at = now() - interval '1 day' WHERE user_id = $1`, ownerID); err != nil {
		t.Fatal(err)
	}
	if out, _ := issueRequest(t, owner, 403, "POST", tokens, fieldObject{"name": "ci", "scopes": []string{"issues:read"}}, "", ""); out["code"] != "recent_auth_required" {
		t.Fatalf("recent auth: %v", out)
	}
	workspaceRequest(t, owner, 204, "POST", "/api/v4/auth/reauthenticate", map[string]string{"password": workspaceFixturePassword}, sameOrigin)
	// The field error says what an expiry may be (A11-7).
	if out, _ := issueRequest(t, owner, 422, "POST", tokens, fieldObject{"name": "ci", "scopes": []string{"issues:read"}, "expiresAt": time.Now().AddDate(1, 1, 0)}, "", ""); !strings.Contains(fmt.Sprint(out["fieldErrors"]), "Choose an expiry in the future") {
		t.Fatalf("expiry title: %v", out)
	}
	issueRequest(t, owner, 422, "POST", tokens, fieldObject{"name": "ci", "scopes": []string{"admin"}}, "", "")
	created, _ := issueRequest(t, owner, 201, "POST", tokens, fieldObject{"name": "ci", "scopes": []string{"issues:read", "issues:write"}}, "", "")
	secret := created["secret"].(string)
	rw := created["token"].(map[string]any)
	if !strings.HasPrefix(secret, tenancy.TokenPrefix) || !strings.HasPrefix(secret, rw["prefix"].(string)) {
		t.Fatalf("created: %v", created)
	}
	listed, _ := issueRequest(t, owner, 200, "GET", tokens, nil, "", "")
	if items := listed["items"].([]any); len(items) != 1 || items[0].(map[string]any)["secret"] != nil {
		t.Fatalf("listed: %v", listed)
	}
	if n := count(t, d, `SELECT count(*) FROM audit_events WHERE action = 'api_token.created' AND actor_user_id = $1 AND target_id = $2`, ownerID, rw["id"]); n != 1 {
		t.Fatalf("token audit: %d", n)
	}
	if n := count(t, d, `SELECT count(*) FROM api_tokens WHERE token_hash = sha256(convert_to($1, 'UTF8'))`, secret); n != 1 {
		t.Fatal("token stored as its SHA-256 hash")
	}

	// The token acts as the service identity, inside its workspace and scopes only.
	botClient := &client{t: t, srv: owner.srv, bearer: secret}
	issue, _ := issueRequest(t, botClient, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(eng), "title": "From the bot"}, "", "b1")
	issueRequest(t, botClient, 200, "GET", workspace+"/issues/"+issue["id"].(string), nil, "", "")
	issueRequest(t, botClient, 201, "POST", workspace+"/issues/"+issue["id"].(string)+"/comments",
		fieldObject{"body": document(paragraph(fieldObject{"type": "text", "text": "Hello"}))}, `"1"`, "b2")
	if n := count(t, d, `SELECT count(*) FROM audit_events WHERE action = 'issue.created' AND actor_user_id = $1 AND details->>'tokenId' = $2`, botID, rw["id"]); n != 1 {
		t.Fatalf("issue created as the service identity, audited with its token: %d", n)
	}
	if n := count(t, d, `SELECT count(*) FROM audit_events WHERE action = 'issue.created' AND actor_user_id <> $1 AND details ? 'tokenId'`, botID); n != 0 {
		t.Fatalf("session writes carry no token: %d", n)
	}
	if n := count(t, d, `SELECT count(*) FROM api_tokens WHERE id = $1 AND last_used_at IS NOT NULL`, rw["id"]); n != 1 {
		t.Fatal("last use recorded")
	}
	issueRequest(t, botClient, 404, "GET", workspaceB+"/issues", nil, "", "")
	issueRequest(t, botClient, 404, "GET", workspaceB, nil, "", "")
	for _, op := range [][2]string{{"GET", "/api/v4/me"}, {"GET", "/api/v4/me/sessions"}, {"GET", "/api/v4/workspaces"}, {"GET", workspace + "/members"},
		{"GET", workspace + "/service-identities"}, {"GET", workspace + "/me/api-tokens"}, {"GET", workspace + "/export"}, {"GET", "/api/v4/admin/invites"},
		{"DELETE", workspace + "/issues/" + issue["id"].(string)}} {
		if out, _ := issueRequest(t, botClient, 403, op[0], op[1], nil, "", ""); out["code"] != "token_not_allowed" {
			t.Fatalf("%s %s: %v", op[0], op[1], out)
		}
	}
	issueRequest(t, botClient, 401, "GET", "/api/v4/events", nil, "", "")

	readOnly, _ := issueRequest(t, owner, 201, "POST", tokens, fieldObject{"name": "reader", "scopes": []string{"issues:read"}}, "", "")
	reader := &client{t: t, srv: owner.srv, bearer: readOnly["secret"].(string)}
	issueRequest(t, reader, 200, "GET", workspace+"/issues/"+issue["id"].(string), nil, "", "")
	if out, _ := issueRequest(t, reader, 403, "POST", workspace+"/issues", fieldObject{"projectId": leafID(eng), "title": "No"}, "", "r1"); out["code"] != "insufficient_scope" {
		t.Fatalf("scope: %v", out)
	}

	// Personal tokens: a member manages only their own.
	mine := workspace + "/me/api-tokens"
	personal, _ := issueRequest(t, member, 201, "POST", mine, fieldObject{"name": "laptop", "scopes": []string{"issues:read"}, "expiresAt": time.Now().AddDate(0, 1, 0)}, "", "")
	memberToken := &client{t: t, srv: owner.srv, bearer: personal["secret"].(string)}
	issueRequest(t, memberToken, 200, "GET", workspace+"/issues/"+issue["id"].(string), nil, "", "")
	issueRequest(t, member, 404, "DELETE", mine+"/"+readOnly["token"].(map[string]any)["id"].(string), nil, "", "")
	if own, _ := issueRequest(t, member, 200, "GET", mine, nil, "", ""); len(own["items"].([]any)) != 1 {
		t.Fatalf("own tokens: %v", own)
	}

	// Expired and revoked tokens are refused.
	if _, err := d.Owner.Exec(t.Context(), `UPDATE api_tokens SET expires_at = now() - interval '1 minute' WHERE id = $1`, personal["token"].(map[string]any)["id"]); err != nil {
		t.Fatal(err)
	}
	issueRequest(t, memberToken, 401, "GET", workspace+"/issues/"+issue["id"].(string), nil, "", "")
	issueRequest(t, owner, 204, "DELETE", tokens+"/"+readOnly["token"].(map[string]any)["id"].(string), nil, "", "")
	issueRequest(t, reader, 401, "GET", workspace+"/issues/"+issue["id"].(string), nil, "", "")
	if n := count(t, d, `SELECT count(*) FROM audit_events WHERE action = 'api_token.revoked'`); n != 1 {
		t.Fatalf("revoke audit: %d", n)
	}

	// Disabling the identity revokes its tokens.
	disabled, _ := issueRequest(t, owner, 200, "PATCH", workspace+"/service-identities/"+botID, fieldObject{"active": false}, fmt.Sprintf(`"%v"`, bot["version"]), "")
	if disabled["active"] != false || disabled["disabledAt"] == nil {
		t.Fatalf("disabled: %v", disabled)
	}
	issueRequest(t, botClient, 401, "GET", workspace+"/issues/"+issue["id"].(string), nil, "", "")
	if n := count(t, d, `SELECT count(*) FROM api_tokens WHERE user_id = $1 AND revoked_at IS NULL`, botID); n != 0 {
		t.Fatalf("live tokens after disabling: %d", n)
	}
	issueRequest(t, owner, 409, "POST", tokens, fieldObject{"name": "again", "scopes": []string{"issues:read"}}, "", "")
	if n := count(t, d, `SELECT count(*) FROM audit_events WHERE action = 'service_identity.disabled' AND actor_user_id = $1`, ownerID); n != 1 {
		t.Fatalf("disable audit: %d", n)
	}
}

// Automation rules may run as a service identity; losing access disables the rule.
func TestAutomationRunAs(t *testing.T) {
	t.Parallel()
	d, owner, workspace, _, _ := bootServer(t, httpserver.Deps{})
	svc := tenancy.New(d.App)
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	manager, managerID := registerWorkspaceMember(t, owner, workspace, "manager@example.com", "member")
	grantFixture(t, owner, eng, managerID, "manager")
	bot, _ := issueRequest(t, owner, 201, "POST", workspace+"/service-identities", fieldObject{"name": "Triage bot"}, "", "")
	botID := bot["id"].(string)
	def := definition(map[string]any{"type": "issue.created"},
		[]map[string]any{{"id": "note", "type": "action", "action": map[string]any{"type": "issue.comment", "text": "Triaged"}}}, [3]string{"trigger", "note", ""})
	rules := eng + "/automations"

	// runAs must be an active service identity that can edit issues in the project.
	issueRequest(t, manager, 422, "POST", rules, fieldObject{"name": "Triage", "draft": def, "runAs": botID}, "", "")
	issueRequest(t, manager, 422, "POST", rules, fieldObject{"name": "Triage", "draft": def, "runAs": managerID}, "", "")
	grant := grantFixture(t, owner, eng, botID, "contributor")
	r, _ := issueRequest(t, manager, 201, "POST", rules, fieldObject{"name": "Triage", "draft": def}, "", "")
	path := rules + "/" + r["id"].(string)
	r = publish(t, manager, path, r["version"])
	commentBy := func(title, key, author string) {
		t.Helper()
		issue, _ := issueRequest(t, manager, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(eng), "title": title}, "", key)
		drain(t, d, svc)
		comments, _ := issueRequest(t, manager, 200, "GET", workspace+"/issues/"+issue["id"].(string)+"/comments", nil, "", "")
		if items := comments["items"].([]any); len(items) != 1 || items[0].(map[string]any)["authorId"] != author {
			t.Fatalf("%s: comment by %s: %v", title, author, comments)
		}
	}

	// Saving runAs in the draft does not change the live rule until it is published.
	r, _ = issueRequest(t, manager, 200, "PUT", path, fieldObject{"name": "Triage", "draft": def, "runAs": botID}, fmt.Sprintf(`"%v"`, r["version"]), "")
	if r["runAs"] != botID {
		t.Fatalf("rule: %v", r)
	}
	commentBy("Zero", "a0", managerID)
	issueRequest(t, manager, 200, "POST", path+"/publish", nil, fmt.Sprintf(`"%v"`, r["version"]), "")
	commentBy("One", "a1", botID)

	// The identity loses access: the next run fails and disables the rule.
	workspaceRequest(t, owner, 204, "DELETE", eng+"/grants/"+grant, nil, workspacePrecondition(workspaceVersion(t, owner, eng)))
	issueRequest(t, manager, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(eng), "title": "Two"}, "", "a2")
	drain(t, d, svc)
	got, _ := issueRequest(t, manager, 200, "GET", path, nil, "", "")
	if got["enabled"] != false || got["disabledReason"] != "run_as_lost_access" {
		t.Fatalf("rule after losing access: %v", got)
	}
}

// A password reset revokes the account's API tokens; importing an archive never attaches
// another workspace's service identity, and a service user left without an identity
// can be removed.
func TestTokenRevocationAndImportedServiceUsers(t *testing.T) {
	t.Parallel()
	storage, err := attachment.Open(t.TempDir(), 1<<20, 8<<20)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = storage.Close() })
	d, owner, workspace, _, _ := bootServer(t, httpserver.Deps{Attachments: storage})
	member, memberID := registerWorkspaceMember(t, owner, workspace, "member@example.com", "member")
	personal, _ := issueRequest(t, member, 201, "POST", workspace+"/me/api-tokens", fieldObject{"name": "laptop", "scopes": []string{"issues:read"}}, "", "")
	token := &client{t: t, srv: owner.srv, bearer: personal["secret"].(string)}
	issueRequest(t, token, 200, "GET", workspace, nil, "", "")
	reset, _ := workspaceRequest(t, owner, 201, "POST", "/api/v4/admin/users/"+memberID+"/password-reset", nil, sameOrigin)
	workspaceRequest(t, &client{t: t, srv: owner.srv}, 204, "POST", "/api/v4/auth/password-reset", map[string]string{"token": reset["token"].(string), "password": "a brand new long password"}, sameOrigin)
	issueRequest(t, token, 401, "GET", workspace, nil, "", "")
	if n := count(t, d, `SELECT count(*) FROM audit_events WHERE action = 'api_token.revoked_all' AND target_id = $1 AND details->>'count' = '1'`, memberID); n != 1 {
		t.Fatalf("token revocation audit: %d", n)
	}

	bot, _ := issueRequest(t, owner, 201, "POST", workspace+"/service-identities", fieldObject{"name": "Import bot"}, "", "")
	botID := bot["id"].(string)
	if _, err := d.Owner.Exec(t.Context(), `INSERT INTO project_grants (workspace_id, project_id, user_id, role)
		SELECT workspace_id, id, $2, 'contributor' FROM projects WHERE workspace_id = $1 LIMIT 1`, strings.TrimPrefix(workspace, "/api/v4/workspaces/"), botID); err != nil {
		t.Fatal(err)
	}
	code, archive := rawRequest(t, owner, "GET", workspace+"/export?format=archive", "", nil)
	if code != 200 {
		t.Fatalf("export: %d", code)
	}
	// As on another instance (V4-8 L7): no account has the service user's address.
	if _, err := d.Owner.Exec(t.Context(), `UPDATE users SET email = 'moved-' || email, email_normalized = 'moved-' || email_normalized WHERE id = $1`, botID); err != nil {
		t.Fatal(err)
	}
	code, imported := rawRequest(t, owner, "POST", "/api/v4/workspaces/import?slug=copy&name=Copy", "application/zip", archive)
	if code != 201 || strings.Contains(string(imported), "service.invalid") || strings.Contains(string(imported), "Import bot") {
		t.Fatalf("import: %d %s", code, imported)
	}
	var copyID string
	if err := d.Owner.QueryRow(t.Context(), `SELECT id FROM workspaces WHERE slug = 'copy'`).Scan(&copyID); err != nil {
		t.Fatal(err)
	}
	if n := count(t, d, `SELECT count(*) FROM workspace_memberships WHERE workspace_id = $1 AND user_id = $2`, copyID, botID); n != 0 {
		t.Fatal("the service identity became a member of the imported workspace")
	}
	// A disabled placeholder holding no membership, grant or role, like a former member.
	if n := count(t, d, `SELECT count(*) FROM users u WHERE u.display_name = 'Import bot' AND u.kind = 'person' AND u.status = 'disabled'
		AND u.email LIKE 'former-%@import.invalid' AND NOT EXISTS (SELECT 1 FROM workspace_memberships m WHERE m.user_id = u.id)
		AND NOT EXISTS (SELECT 1 FROM project_grants g WHERE g.user_id = u.id)`); n != 1 {
		t.Fatalf("placeholder for the service identity: %d", n)
	}

	// A service user that is a member without an identity here (an older import).
	if _, err := d.Owner.Exec(t.Context(), `INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')`, copyID, botID); err != nil {
		t.Fatal(err)
	}
	copyWorkspace := "/api/v4/workspaces/" + copyID
	workspaceRequest(t, owner, 403, "PATCH", copyWorkspace+"/members/"+botID, map[string]string{"role": "admin"}, workspacePrecondition(workspaceVersion(t, owner, copyWorkspace)))
	workspaceRequest(t, owner, 204, "DELETE", copyWorkspace+"/members/"+botID, nil, workspacePrecondition(workspaceVersion(t, owner, copyWorkspace)))
	workspaceRequest(t, owner, 403, "DELETE", workspace+"/members/"+botID, nil, workspacePrecondition(workspaceVersion(t, owner, workspace)))
}

//go:build integration

package httpserver_test

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"schoty/internal/httpserver"
	"schoty/internal/tenancy"
)

// Service identities and API tokens (V4-1, ADR 0044).
func TestServiceIdentitiesAndTokens(t *testing.T) {
	d, owner, org, orgB, ownerID := bootServer(t, httpserver.Deps{})
	team := createTeamFixture(t, owner, org, "eng", "Engineering")
	eng := createProjectFixture(t, owner, org, team, "eng", "ENG", "Engineering")
	member, memberID := registerOrgMember(t, owner, org, "member@example.com", "member")
	grantFixture(t, owner, eng, "userId", memberID, "contributor")
	anon := &client{t: t, srv: owner.srv}

	// Only organization owners and admins manage service identities.
	issueRequest(t, member, 403, "GET", org+"/service-identities", nil, "", "")
	issueRequest(t, member, 403, "POST", org+"/service-identities", fieldObject{"name": "Bot"}, "", "")
	issueRequest(t, owner, 422, "POST", org+"/service-identities", fieldObject{"name": " "}, "", "")
	bot, _ := issueRequest(t, owner, 201, "POST", org+"/service-identities", fieldObject{"name": "Build bot", "description": "CI"}, "", "")
	botID, email := bot["id"].(string), bot["email"].(string)
	if bot["active"] != true || !strings.HasSuffix(email, "@service.invalid") {
		t.Fatalf("service identity: %v", bot)
	}
	list, _ := issueRequest(t, owner, 200, "GET", org+"/service-identities", nil, "", "")
	if items := list["items"].([]any); len(items) != 1 {
		t.Fatalf("list: %v", list)
	}
	issueRequest(t, member, 403, "GET", org+"/service-identities/"+botID+"/tokens", nil, "", "")
	issueRequest(t, member, 403, "PATCH", org+"/service-identities/"+botID, fieldObject{"active": false}, `"1"`, "")
	issueRequest(t, owner, 404, "GET", orgB+"/service-identities/"+botID+"/tokens", nil, "", "")
	issueRequest(t, owner, 404, "GET", org+"/service-identities/"+memberID+"/tokens", nil, "", "")

	// It is an ordinary member (assignable, granted per project) whose role is fixed.
	members, _ := issueRequest(t, owner, 200, "GET", org+"/members", nil, "", "")
	found := false
	for _, m := range members["items"].([]any) {
		if m := m.(map[string]any); m["userId"] == botID {
			found = m["kind"] == "service" && m["role"] == "member"
		}
	}
	if !found {
		t.Fatalf("service identity among members: %v", members)
	}
	orgRequest(t, owner, 403, "PATCH", org+"/members/"+botID, map[string]string{"role": "admin"}, orgPrecondition(orgVersion(t, owner, org)))
	orgRequest(t, owner, 403, "DELETE", org+"/members/"+botID, nil, orgPrecondition(orgVersion(t, owner, org)))
	grantFixture(t, owner, eng, "userId", botID, "contributor")

	// It cannot sign in, have its password reset, or accept an invitation.
	if out, _ := orgRequest(t, anon, 401, "POST", "/api/v1/auth/login", map[string]string{"email": email, "password": orgFixturePassword}, sameOrigin); out["code"] != "invalid_credentials" {
		t.Fatalf("login: %v", out)
	}
	orgRequest(t, owner, 404, "POST", "/api/v1/admin/users/"+botID+"/password-reset", nil, sameOrigin)
	invite, _ := issueOrgInvite(t, owner, orgB, email, "member")
	orgRequest(t, anon, 409, "POST", orgB+"/invites/redeem", signupInvite(invite), sameOrigin)

	// Creating a token needs recent authentication and is audited.
	tokens := org + "/service-identities/" + botID + "/tokens"
	if _, err := d.Owner.Exec(t.Context(), `UPDATE sessions SET recent_auth_at = now() - interval '1 day' WHERE user_id = $1`, ownerID); err != nil {
		t.Fatal(err)
	}
	if out, _ := issueRequest(t, owner, 403, "POST", tokens, fieldObject{"name": "ci", "scopes": []string{"issues:read"}}, "", ""); out["code"] != "recent_auth_required" {
		t.Fatalf("recent auth: %v", out)
	}
	orgRequest(t, owner, 204, "POST", "/api/v1/auth/reauthenticate", map[string]string{"password": orgFixturePassword}, sameOrigin)
	issueRequest(t, owner, 422, "POST", tokens, fieldObject{"name": "ci", "scopes": []string{"issues:read"}, "expiresAt": time.Now().AddDate(1, 1, 0)}, "", "")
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

	// The token acts as the service identity, inside its organization and scopes only.
	botClient := &client{t: t, srv: owner.srv, bearer: secret}
	issue, _ := issueRequest(t, botClient, 201, "POST", org+"/issues", fieldObject{"projectId": leafID(eng), "title": "From the bot"}, "", "b1")
	issueRequest(t, botClient, 200, "GET", org+"/issues/"+issue["id"].(string), nil, "", "")
	issueRequest(t, botClient, 201, "POST", org+"/issues/"+issue["id"].(string)+"/comments",
		fieldObject{"body": document(paragraph(fieldObject{"type": "text", "text": "Hello"}))}, `"1"`, "b2")
	if n := count(t, d, `SELECT count(*) FROM audit_events WHERE action = 'issue.created' AND actor_user_id = $1`, botID); n != 1 {
		t.Fatalf("issue created as the service identity: %d", n)
	}
	if n := count(t, d, `SELECT count(*) FROM api_tokens WHERE id = $1 AND last_used_at IS NOT NULL`, rw["id"]); n != 1 {
		t.Fatal("last use recorded")
	}
	issueRequest(t, botClient, 404, "GET", orgB+"/issues", nil, "", "")
	issueRequest(t, botClient, 404, "GET", orgB, nil, "", "")
	for _, op := range [][2]string{{"GET", "/api/v1/me"}, {"GET", "/api/v1/me/sessions"}, {"GET", "/api/v1/orgs"}, {"GET", org + "/members"},
		{"GET", org + "/service-identities"}, {"GET", org + "/me/api-tokens"}, {"GET", org + "/export"}, {"GET", "/api/v1/admin/invites"},
		{"DELETE", org + "/issues/" + issue["id"].(string)}} {
		if out, _ := issueRequest(t, botClient, 403, op[0], op[1], nil, "", ""); out["code"] != "token_not_allowed" {
			t.Fatalf("%s %s: %v", op[0], op[1], out)
		}
	}
	issueRequest(t, botClient, 401, "GET", "/api/v1/events", nil, "", "")

	readOnly, _ := issueRequest(t, owner, 201, "POST", tokens, fieldObject{"name": "reader", "scopes": []string{"issues:read"}}, "", "")
	reader := &client{t: t, srv: owner.srv, bearer: readOnly["secret"].(string)}
	issueRequest(t, reader, 200, "GET", org+"/issues/"+issue["id"].(string), nil, "", "")
	if out, _ := issueRequest(t, reader, 403, "POST", org+"/issues", fieldObject{"projectId": leafID(eng), "title": "No"}, "", "r1"); out["code"] != "insufficient_scope" {
		t.Fatalf("scope: %v", out)
	}

	// Personal tokens: a member manages only their own.
	mine := org + "/me/api-tokens"
	personal, _ := issueRequest(t, member, 201, "POST", mine, fieldObject{"name": "laptop", "scopes": []string{"issues:read"}, "expiresAt": time.Now().AddDate(0, 1, 0)}, "", "")
	memberToken := &client{t: t, srv: owner.srv, bearer: personal["secret"].(string)}
	issueRequest(t, memberToken, 200, "GET", org+"/issues/"+issue["id"].(string), nil, "", "")
	issueRequest(t, member, 404, "DELETE", mine+"/"+readOnly["token"].(map[string]any)["id"].(string), nil, "", "")
	if own, _ := issueRequest(t, member, 200, "GET", mine, nil, "", ""); len(own["items"].([]any)) != 1 {
		t.Fatalf("own tokens: %v", own)
	}

	// Expired and revoked tokens are refused.
	if _, err := d.Owner.Exec(t.Context(), `UPDATE api_tokens SET expires_at = now() - interval '1 minute' WHERE id = $1`, personal["token"].(map[string]any)["id"]); err != nil {
		t.Fatal(err)
	}
	issueRequest(t, memberToken, 401, "GET", org+"/issues/"+issue["id"].(string), nil, "", "")
	issueRequest(t, owner, 204, "DELETE", tokens+"/"+readOnly["token"].(map[string]any)["id"].(string), nil, "", "")
	issueRequest(t, reader, 401, "GET", org+"/issues/"+issue["id"].(string), nil, "", "")
	if n := count(t, d, `SELECT count(*) FROM audit_events WHERE action = 'api_token.revoked'`); n != 1 {
		t.Fatalf("revoke audit: %d", n)
	}

	// Disabling the identity revokes its tokens.
	disabled, _ := issueRequest(t, owner, 200, "PATCH", org+"/service-identities/"+botID, fieldObject{"active": false}, fmt.Sprintf(`"%v"`, bot["version"]), "")
	if disabled["active"] != false || disabled["disabledAt"] == nil {
		t.Fatalf("disabled: %v", disabled)
	}
	issueRequest(t, botClient, 401, "GET", org+"/issues/"+issue["id"].(string), nil, "", "")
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
	d, owner, org, _, _ := bootServer(t, httpserver.Deps{})
	svc := tenancy.New(d.App)
	team := createTeamFixture(t, owner, org, "eng", "Engineering")
	eng := createProjectFixture(t, owner, org, team, "eng", "ENG", "Engineering")
	manager, managerID := registerOrgMember(t, owner, org, "manager@example.com", "member")
	grantFixture(t, owner, eng, "userId", managerID, "manager")
	bot, _ := issueRequest(t, owner, 201, "POST", org+"/service-identities", fieldObject{"name": "Triage bot"}, "", "")
	botID := bot["id"].(string)
	def := definition(map[string]any{"type": "issue.created"},
		[]map[string]any{{"id": "note", "type": "action", "action": map[string]any{"type": "issue.comment", "text": "Triaged"}}}, [3]string{"trigger", "note", ""})
	rules := eng + "/automations"

	// runAs must be an active service identity that can edit issues in the project.
	issueRequest(t, manager, 422, "POST", rules, fieldObject{"name": "Triage", "draft": def, "runAs": botID}, "", "")
	issueRequest(t, manager, 422, "POST", rules, fieldObject{"name": "Triage", "draft": def, "runAs": managerID}, "", "")
	grant := grantFixture(t, owner, eng, "userId", botID, "contributor")
	r, _ := issueRequest(t, manager, 201, "POST", rules, fieldObject{"name": "Triage", "draft": def, "runAs": botID}, "", "")
	if r["runAs"] != botID {
		t.Fatalf("rule: %v", r)
	}
	path := rules + "/" + r["id"].(string)
	publish(t, manager, path, r["version"])

	first, _ := issueRequest(t, manager, 201, "POST", org+"/issues", fieldObject{"projectId": leafID(eng), "title": "One"}, "", "a1")
	drain(t, d, svc)
	comments, _ := issueRequest(t, manager, 200, "GET", org+"/issues/"+first["id"].(string)+"/comments", nil, "", "")
	if items := comments["items"].([]any); len(items) != 1 || items[0].(map[string]any)["authorId"] != botID {
		t.Fatalf("comment by the service identity: %v", comments)
	}

	// The identity loses access: the next run fails and disables the rule.
	orgRequest(t, owner, 204, "DELETE", eng+"/grants/"+grant, nil, orgPrecondition(orgVersion(t, owner, eng)))
	issueRequest(t, manager, 201, "POST", org+"/issues", fieldObject{"projectId": leafID(eng), "title": "Two"}, "", "a2")
	drain(t, d, svc)
	got, _ := issueRequest(t, manager, 200, "GET", path, nil, "", "")
	if got["enabled"] != false || got["disabledReason"] != "run_as_lost_access" {
		t.Fatalf("rule after losing access: %v", got)
	}
}

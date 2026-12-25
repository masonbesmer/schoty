//go:build integration

package httpserver_test

import (
	"context"
	"log/slog"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"schoty/internal/db/dbtest"
	"schoty/internal/httpserver"
	"schoty/internal/identity"
)

// ADR 0081: soft delete of workspaces and projects, instance administrators managing
// people, and changing one's own password without email.
func TestSoftDeleteAndAccountAdministration(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := context.Background()
	ids := identity.New(d.App)
	base, _ := url.Parse(origin)
	server := httptest.NewServer(httpserver.New(httpserver.Deps{
		Log: slog.New(slog.DiscardHandler), Pool: d.App, Identity: ids, Sec: httpserver.Security{BaseURL: base},
	}))
	defer server.Close()
	const password = "correct horse battery staple"
	request := func(c *client, want int, method, path, body string) map[string]any {
		t.Helper()
		code, json, _ := c.do(method, path, body, sameOrigin)
		if code != want {
			t.Fatalf("%s %s: status %d, want %d (code %v)", method, path, code, want, json["code"])
		}
		return json
	}
	admin := &client{t: t, srv: server}
	token, _ := ids.CreateSetupToken(ctx)
	code, _, res := admin.do("POST", "/api/v4/setup", `{"setupToken":"`+token+`","email":"admin@example.com","displayName":"Admin","password":"`+password+`"}`, sameOrigin)
	if code != 201 {
		t.Fatalf("setup %d", code)
	}
	admin.cookie = strings.SplitN(res.Header.Get("Set-Cookie"), ";", 2)[0]
	invite := request(admin, 201, "POST", "/api/v4/admin/invites", `{"email":"peer@example.com"}`)
	// One open invitation per address, whatever its case (A03-16); a password of spaces is refused (A01-10).
	if out := request(admin, 409, "POST", "/api/v4/admin/invites", `{"email":"Peer@Example.com"}`); out["code"] != "invite_exists" {
		t.Fatalf("second open invitation: %v", out)
	}
	if out := request(&client{t: t, srv: server}, 422, "POST", "/api/v4/invites/redeem", `{"token":"`+invite["token"].(string)+`","displayName":"Peer","password":"            "}`); out["code"] != "validation_failed" {
		t.Fatalf("invite with a blank password: %v", out)
	}
	peer := &client{t: t, srv: server}
	code, peerUser, res := peer.do("POST", "/api/v4/invites/redeem", `{"token":"`+invite["token"].(string)+`","displayName":"Peer","password":"`+password+`"}`, sameOrigin)
	if code != 201 {
		t.Fatalf("redeem %d", code)
	}
	peer.cookie = strings.SplitN(res.Header.Get("Set-Cookie"), ";", 2)[0]

	ws := request(admin, 200, "GET", "/api/v4/workspaces", "")["items"].([]any)[0].(map[string]any)["id"].(string)
	wsPath := "/api/v4/workspaces/" + ws
	starter := request(admin, 200, "GET", wsPath+"/projects", "")["items"].([]any)[0].(map[string]any)["id"].(string)
	own := request(peer, 201, "POST", "/api/v4/workspaces", `{"slug":"peer-workspace","name":"Peer"}`)["id"].(string)
	ownPath := "/api/v4/workspaces/" + own

	// Projects: members below admin cannot delete; owners can, and restore.
	request(peer, 404, "DELETE", wsPath, "")
	request(peer, 404, "DELETE", wsPath+"/projects/"+starter, "")
	if _, err := d.Owner.Exec(ctx, `INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')`, ws, peerUser["id"]); err != nil {
		t.Fatal(err)
	}
	request(peer, 403, "DELETE", wsPath+"/projects/"+starter, "")
	request(peer, 403, "DELETE", wsPath, "")
	request(admin, 204, "DELETE", wsPath+"/projects/"+starter, "")
	if items := request(admin, 200, "GET", wsPath+"/projects", "")["items"].([]any); len(items) != 0 {
		t.Fatalf("deleted project still listed: %v", items)
	}
	request(admin, 404, "GET", wsPath+"/projects/"+starter, "")
	if items := request(admin, 200, "GET", wsPath+"/deleted-projects", "")["items"].([]any); len(items) != 1 {
		t.Fatalf("deleted projects %v", items)
	}
	request(peer, 403, "GET", wsPath+"/deleted-projects", "")
	request(admin, 204, "POST", wsPath+"/projects/"+starter+"/undelete", "")
	request(admin, 200, "GET", wsPath+"/projects/"+starter, "")

	// Workspaces: the owner deletes; it vanishes; only an instance administrator restores.
	request(peer, 204, "DELETE", ownPath, "")
	request(peer, 404, "GET", ownPath, "")
	request(peer, 404, "GET", ownPath+"/projects", "")
	request(peer, 403, "POST", "/api/v4/admin/workspaces/"+own+"/restore", "")
	deleted := false
	for _, row := range request(admin, 200, "GET", "/api/v4/admin/workspaces", "")["items"].([]any) {
		if r := row.(map[string]any); r["id"] == own {
			_, deleted = r["deletedAt"]
		}
	}
	if !deleted {
		t.Fatal("admin list must show the deletion")
	}
	request(admin, 404, "POST", "/api/v4/admin/workspaces/"+own+"/join", "")
	request(admin, 204, "POST", "/api/v4/admin/workspaces/"+own+"/restore", "")
	request(peer, 200, "GET", ownPath, "")
	// ADR 0010: disabling the only active owner of a live workspace is refused (QA A03-3).
	peerAccount := "/api/v4/admin/users/" + peerUser["id"].(string)
	if body := request(admin, 409, "PATCH", peerAccount, `{"status":"disabled"}`); body["code"] != "last_owner" || !strings.Contains(body["title"].(string), "only active owner of Peer.") {
		t.Fatalf("disabling the only owner: %v", body)
	}
	request(peer, 200, "GET", "/api/v4/me", "")
	// An instance administrator deletes any workspace without being a member.
	request(admin, 204, "DELETE", ownPath, "")
	request(peer, 404, "GET", ownPath, "")

	// People: instance administrators only.
	request(peer, 403, "GET", "/api/v4/admin/users", "")
	if items := request(admin, 200, "GET", "/api/v4/admin/users", "")["items"].([]any); len(items) != 2 {
		t.Fatalf("users %v", items)
	}
	adminID := request(admin, 200, "GET", "/api/v4/me", "")["id"].(string)
	if body := request(admin, 422, "PATCH", "/api/v4/admin/users/"+adminID, `{"isInstanceAdmin":false}`); body["code"] != "self_management" {
		t.Fatalf("self demotion %v", body)
	}
	peerPath := "/api/v4/admin/users/" + peerUser["id"].(string)
	request(admin, 204, "PATCH", peerPath, `{"status":"disabled"}`) // the workspace Peer is deleted now
	request(peer, 401, "GET", "/api/v4/me", "")
	request(admin, 204, "PATCH", peerPath, `{"status":"active","displayName":"Peer Renamed","isInstanceAdmin":true}`)
	if out := request(admin, 422, "PUT", peerPath+"/password", `{"password":"                "}`); out["code"] != "validation_failed" {
		t.Fatalf("admin set a blank password: %v", out)
	}
	request(admin, 204, "PUT", peerPath+"/password", `{"password":"another long password"}`)
	code, _, res = peer.do("POST", "/api/v4/auth/login", `{"email":"peer@example.com","password":"another long password"}`, sameOrigin)
	if code != 200 {
		t.Fatalf("login with the admin-set password: %d", code)
	}
	peer.cookie = strings.SplitN(res.Header.Get("Set-Cookie"), ";", 2)[0]
	if me := request(peer, 200, "GET", "/api/v4/me", ""); me["displayName"] != "Peer Renamed" || me["isInstanceAdmin"] != true || me["hasPassword"] != true {
		t.Fatalf("me %v", me)
	}
	request(admin, 204, "POST", peerPath+"/sign-out", "")
	request(peer, 401, "GET", "/api/v4/me", "")
	request(admin, 204, "DELETE", peerPath+"/two-factor", "")
	request(admin, 404, "DELETE", peerPath+"/sso", "")

	// One's own password, without email.
	// Prompts that ask only for a password do not mention an email (QA A01-4).
	if out := request(admin, 401, "PUT", "/api/v4/me/password", `{"currentPassword":"wrong password here","newPassword":"a brand new password"}`); out["code"] != "invalid_credentials" ||
		out["title"] != "Your current password is incorrect." {
		t.Fatalf("wrong current password: %v", out)
	}
	if out := request(admin, 401, "POST", "/api/v4/auth/reauthenticate", `{"password":"wrong password here"}`); out["title"] != "Incorrect password." {
		t.Fatalf("wrong password when confirming: %v", out)
	}
	// The error names the request field, newPassword (A01-12); a password of spaces is refused (A01-10).
	for body, code := range map[string]string{`{"currentPassword":"` + password + `","newPassword":"short"}`: "length", `{"currentPassword":"` + password + `","newPassword":"              "}`: "blank"} {
		out := request(admin, 422, "PUT", "/api/v4/me/password", body)
		fields, _ := out["fieldErrors"].([]any)
		if len(fields) != 1 || fields[0].(map[string]any)["field"] != "newPassword" || fields[0].(map[string]any)["code"] != code {
			t.Fatalf("change password %q: %v", code, out)
		}
	}
	request(admin, 204, "PUT", "/api/v4/me/password", `{"currentPassword":"`+password+`","newPassword":"a brand new password"}`)
	request(admin, 200, "GET", "/api/v4/me", "")
}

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

// ADR 0081: soft delete of organizations and projects, instance administrators managing
// people, and changing one's own password without email.
func TestSoftDeleteAndAccountAdministration(t *testing.T) {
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
	code, _, res := admin.do("POST", "/api/v1/setup", `{"setupToken":"`+token+`","email":"admin@example.com","displayName":"Admin","password":"`+password+`"}`, sameOrigin)
	if code != 201 {
		t.Fatalf("setup %d", code)
	}
	admin.cookie = strings.SplitN(res.Header.Get("Set-Cookie"), ";", 2)[0]
	invite := request(admin, 201, "POST", "/api/v1/admin/invites", `{"email":"peer@example.com"}`)
	peer := &client{t: t, srv: server}
	code, peerUser, res := peer.do("POST", "/api/v1/invites/redeem", `{"token":"`+invite["token"].(string)+`","displayName":"Peer","password":"`+password+`"}`, sameOrigin)
	if code != 201 {
		t.Fatalf("redeem %d", code)
	}
	peer.cookie = strings.SplitN(res.Header.Get("Set-Cookie"), ";", 2)[0]

	ws := request(admin, 200, "GET", "/api/v1/orgs", "")["items"].([]any)[0].(map[string]any)["id"].(string)
	wsPath := "/api/v1/orgs/" + ws
	starter := request(admin, 200, "GET", wsPath+"/projects", "")["items"].([]any)[0].(map[string]any)["id"].(string)
	own := request(peer, 201, "POST", "/api/v1/orgs", `{"slug":"peer-org","name":"Peer"}`)["id"].(string)
	ownPath := "/api/v1/orgs/" + own

	// Projects: members below admin cannot delete; owners can, and restore.
	request(peer, 404, "DELETE", wsPath, "")
	request(peer, 404, "DELETE", wsPath+"/projects/"+starter, "")
	if _, err := d.Owner.Exec(ctx, `INSERT INTO org_memberships (org_id, user_id, role) VALUES ($1, $2, 'member')`, ws, peerUser["id"]); err != nil {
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

	// Organizations: the owner deletes; it vanishes; only an instance administrator restores.
	request(peer, 204, "DELETE", ownPath, "")
	request(peer, 404, "GET", ownPath, "")
	request(peer, 404, "GET", ownPath+"/projects", "")
	request(peer, 403, "POST", "/api/v1/admin/orgs/"+own+"/restore", "")
	deleted := false
	for _, row := range request(admin, 200, "GET", "/api/v1/admin/orgs", "")["items"].([]any) {
		if r := row.(map[string]any); r["id"] == own {
			_, deleted = r["deletedAt"]
		}
	}
	if !deleted {
		t.Fatal("admin list must show the deletion")
	}
	request(admin, 404, "POST", "/api/v1/admin/orgs/"+own+"/join", "")
	request(admin, 204, "POST", "/api/v1/admin/orgs/"+own+"/restore", "")
	request(peer, 200, "GET", ownPath, "")
	// An instance administrator deletes any organization without being a member.
	request(admin, 204, "DELETE", ownPath, "")
	request(peer, 404, "GET", ownPath, "")

	// People: instance administrators only.
	request(peer, 403, "GET", "/api/v1/admin/users", "")
	if items := request(admin, 200, "GET", "/api/v1/admin/users", "")["items"].([]any); len(items) != 2 {
		t.Fatalf("users %v", items)
	}
	adminID := request(admin, 200, "GET", "/api/v1/me", "")["id"].(string)
	if body := request(admin, 422, "PATCH", "/api/v1/admin/users/"+adminID, `{"isInstanceAdmin":false}`); body["code"] != "self_management" {
		t.Fatalf("self demotion %v", body)
	}
	peerPath := "/api/v1/admin/users/" + peerUser["id"].(string)
	request(admin, 204, "PATCH", peerPath, `{"status":"disabled"}`)
	request(peer, 401, "GET", "/api/v1/me", "")
	request(admin, 204, "PATCH", peerPath, `{"status":"active","displayName":"Peer Renamed","isInstanceAdmin":true}`)
	request(admin, 204, "PUT", peerPath+"/password", `{"password":"another long password"}`)
	code, _, res = peer.do("POST", "/api/v1/auth/login", `{"email":"peer@example.com","password":"another long password"}`, sameOrigin)
	if code != 200 {
		t.Fatalf("login with the admin-set password: %d", code)
	}
	peer.cookie = strings.SplitN(res.Header.Get("Set-Cookie"), ";", 2)[0]
	if me := request(peer, 200, "GET", "/api/v1/me", ""); me["displayName"] != "Peer Renamed" || me["isInstanceAdmin"] != true || me["hasPassword"] != true {
		t.Fatalf("me %v", me)
	}
	request(admin, 204, "POST", peerPath+"/sign-out", "")
	request(peer, 401, "GET", "/api/v1/me", "")
	request(admin, 204, "DELETE", peerPath+"/two-factor", "")
	request(admin, 404, "DELETE", peerPath+"/sso", "")

	// One's own password, without email.
	request(admin, 401, "PUT", "/api/v1/me/password", `{"currentPassword":"wrong password here","newPassword":"a brand new password"}`)
	request(admin, 204, "PUT", "/api/v1/me/password", `{"currentPassword":"`+password+`","newPassword":"a brand new password"}`)
	request(admin, 200, "GET", "/api/v1/me", "")
}

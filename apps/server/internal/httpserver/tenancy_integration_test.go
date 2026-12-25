//go:build integration

package httpserver_test

import (
	"context"
	"log/slog"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/google/uuid"

	"schoty/internal/db/dbtest"
	"schoty/internal/httpserver"
	"schoty/internal/identity"
)

func TestWorkspaceRoutesRequireCurrentMembership(t *testing.T) {
	t.Parallel()
	db := dbtest.New(t)
	ctx := context.Background()
	ids := identity.New(db.App)
	base, _ := url.Parse(origin)
	server := httptest.NewServer(httpserver.New(httpserver.Deps{
		Log: slog.New(slog.DiscardHandler), Pool: db.App, Identity: ids, Sec: httpserver.Security{BaseURL: base},
	}))
	defer server.Close()
	root := "/api/v4/workspaces"
	const password = "correct horse battery staple"
	admin := &client{t: t, srv: server}
	token, err := ids.CreateSetupToken(ctx)
	if err != nil {
		t.Fatal(err)
	}
	code, adminUser, res := admin.do("POST", "/api/v4/setup", `{"setupToken":"`+token+`","email":"admin@example.com","displayName":"Admin","password":"`+password+`"}`, sameOrigin)
	if code != 201 {
		t.Fatalf("setup returned %d", code)
	}
	admin.cookie = strings.SplitN(res.Header.Get("Set-Cookie"), ";", 2)[0]

	request := func(c *client, want int, method, path, body string, headers map[string]string) map[string]any {
		t.Helper()
		code, json, _ := c.do(method, path, body, headers)
		if code != want {
			t.Fatalf("%s %s: status %d, want %d (code %v)", method, path, code, want, json["code"])
		}
		return json
	}
	list := func(c *client, path string, slugs ...string) map[string]any {
		t.Helper()
		page := request(c, 200, "GET", path, "", nil)
		items, ok := page["items"].([]any)
		if !ok || len(items) != len(slugs) {
			t.Fatalf("list %s: %v, want %v", path, items, slugs)
		}
		for i, slug := range slugs {
			if got := items[i].(map[string]any)["slug"]; got != slug {
				t.Fatalf("item %d: got %v, want %q", i, got, slug)
			}
		}
		return page
	}
	anonymous := &client{t: t, srv: server}
	request(anonymous, 401, "GET", root, "", nil)
	setupPage := list(admin, root, "workspace")
	first := setupPage["items"].([]any)[0].(map[string]any)
	a := root + "/" + first["id"].(string)
	if first["role"] != "owner" || first["version"] != float64(1) {
		t.Fatalf("starter workspace %#v", first)
	}

	const create = `{"slug":"other-workspace","name":" Other Workspace "}`
	request(admin, 403, "POST", root, create, nil)
	request(admin, 422, "POST", root, `{"slug":"INVALID","name":"X"}`, sameOrigin)
	second := request(admin, 201, "POST", root, create, sameOrigin)
	b := root + "/" + second["id"].(string)
	if second["name"] != "Other Workspace" || second["role"] != "owner" {
		t.Fatalf("new workspace %#v", second)
	}
	request(admin, 409, "POST", root, create, sameOrigin)
	p1 := list(admin, root+"?limit=1", "workspace")
	p2 := list(admin, root+"?limit=1&cursor="+url.QueryEscape(p1["nextCursor"].(string)), "other-workspace")
	if _, ok := p2["nextCursor"]; ok {
		t.Fatal("last page has a cursor")
	}
	request(admin, 400, "GET", root+"?limit=101", "", nil)
	request(admin, 400, "GET", root+"?cursor=invalid", "", nil)

	invite := request(admin, 201, "POST", "/api/v4/admin/invites", `{"email":"member@example.com"}`, sameOrigin)
	peer := &client{t: t, srv: server}
	code, peerUser, res := peer.do("POST", "/api/v4/invites/redeem", `{"token":"`+invite["token"].(string)+`","displayName":"Member","password":"`+password+`"}`, sameOrigin)
	if code != 201 {
		t.Fatalf("redeem returned %d (%v)", code, peerUser["code"])
	}
	peer.cookie = strings.SplitN(res.Header.Get("Set-Cookie"), ";", 2)[0]
	list(peer, root)
	request(peer, 404, "GET", a, "", nil)
	request(peer, 403, "GET", "/api/v4/admin/workspaces", "", nil)
	request(peer, 403, "POST", "/api/v4/admin/workspaces/"+first["id"].(string)+"/join", "", sameOrigin)
	// Any person may create their own workspace and owns it.
	own := request(peer, 201, "POST", root, `{"slug":"peer-workspace","name":"Peer"}`, sameOrigin)
	if own["role"] != "owner" {
		t.Fatalf("creator role %v", own["role"])
	}
	request(peer, 404, "GET", a, "", nil)

	if _, err := db.Owner.Exec(ctx, `UPDATE users SET is_instance_admin = true WHERE id = $1`, peerUser["id"]); err != nil {
		t.Fatal(err)
	}
	list(peer, root, "peer-workspace")
	request(peer, 404, "GET", b, "", nil)

	if _, err := db.Owner.Exec(ctx, `INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')`, first["id"], peerUser["id"]); err != nil {
		t.Fatal(err)
	}
	list(peer, root, "workspace", "peer-workspace")
	request(peer, 404, "GET", b, "", nil)
	request(peer, 403, "PATCH", a, `{"name":"Forbidden"}`, sameOrigin)
	request(peer, 404, "PATCH", b, `{"name":"Invisible"}`, sameOrigin)
	request(admin, 428, "PATCH", a, `{"name":"Renamed"}`, sameOrigin)
	code, _, res = admin.do("GET", a, "", nil)
	tag := res.Header.Get("ETag")
	if code != 200 || tag != `"1"` {
		t.Fatalf("read workspace: status=%d ETag=%q", code, tag)
	}
	if res.Header.Get("Cache-Control") != "no-store" {
		t.Fatal("workspace details must not be cached across authorization changes")
	}
	withVersion := map[string]string{"Origin": origin, "If-Match": tag}
	code, changed, res := admin.do("PATCH", a, `{"name":"Renamed"}`, withVersion)
	if code != 200 || changed["name"] != "Renamed" || res.Header.Get("ETag") != `"2"` {
		t.Fatalf("update workspace: status=%d body=%v ETag=%q", code, changed, res.Header.Get("ETag"))
	}
	request(admin, 412, "PATCH", a, `{"name":"Stale"}`, withVersion)
	if _, err := db.Owner.Exec(ctx, `DELETE FROM workspace_memberships WHERE user_id = $1`, peerUser["id"]); err != nil {
		t.Fatal(err)
	}
	list(peer, root)
	request(peer, 404, "GET", a, "", nil)

	// An instance administrator sees every workspace and can join one as an owner (audited).
	all := request(peer, 200, "GET", "/api/v4/admin/workspaces", "", nil)["items"].([]any)
	if len(all) != 3 {
		t.Fatalf("admin sees %d workspaces, want 3", len(all))
	}
	for _, row := range all {
		if row.(map[string]any)["isMember"] != false {
			t.Fatalf("membership flag %v", row)
		}
	}
	request(peer, 404, "POST", "/api/v4/admin/workspaces/"+uuid.NewString()+"/join", "", sameOrigin)
	request(peer, 204, "POST", "/api/v4/admin/workspaces/"+second["id"].(string)+"/join", "", sameOrigin)
	request(peer, 204, "POST", "/api/v4/admin/workspaces/"+second["id"].(string)+"/join", "", sameOrigin)
	if got := request(peer, 200, "GET", b, "", nil); got["role"] != "owner" {
		t.Fatalf("joined role %v", got["role"])
	}
	var joins int
	if err := db.Owner.QueryRow(ctx, `SELECT count(*) FROM audit_events WHERE action = 'workspace.admin_joined' AND actor_user_id = $1`, peerUser["id"]).Scan(&joins); err != nil || joins != 1 {
		t.Fatalf("audit rows %d err %v", joins, err)
	}

	if _, err := db.Owner.Exec(ctx, `UPDATE sessions SET recent_auth_at = now() - interval '1 hour' WHERE user_id = $1`, adminUser["id"]); err != nil {
		t.Fatal(err)
	}
	if body := request(admin, 403, "POST", root, `{"slug":"third-workspace","name":"Third"}`, sameOrigin); body["code"] != "recent_auth_required" {
		t.Fatalf("unexpected problem %v", body)
	}
}

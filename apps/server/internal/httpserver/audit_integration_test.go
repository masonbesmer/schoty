//go:build integration

package httpserver_test

import (
	"context"
	"encoding/base64"
	"encoding/binary"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"schoty/internal/httpserver"
)

func TestAuditViewer(t *testing.T) {
	t.Parallel()
	d, owner, a, b, ownerID := bootServer(t, httpserver.Deps{})
	ctx := context.Background()
	workspaceA, workspaceB := strings.TrimPrefix(a, "/api/v4/workspaces/"), strings.TrimPrefix(b, "/api/v4/workspaces/")
	admin, adminID := registerWorkspaceMember(t, owner, a, "admin@example.test", "admin")
	member, memberID := registerWorkspaceMember(t, owner, a, "member@example.test", "member")
	guest, _ := registerWorkspaceMember(t, owner, a, "guest@example.test", "guest")
	outsider, outsiderID := registerWorkspaceMember(t, owner, b, "outsider@example.test", "member")
	_, bot := agentToken(t, owner, a, "Reader", []string{"issues:read"})
	// member becomes an instance administrator but stays an ordinary workspace member.
	if _, err := d.Owner.Exec(ctx, `UPDATE users SET is_instance_admin = true WHERE id = $1`, memberID); err != nil {
		t.Fatal(err)
	}

	base := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	insert := func(workspace any, actor any, action, targetType string, at time.Time) string {
		t.Helper()
		var id string
		if err := d.Owner.QueryRow(ctx, `INSERT INTO audit_events (workspace_id, actor_user_id, action, target_type, target_id, client_ip, request_id, details, occurred_at)
			VALUES ($1, $2, $3, $4, 'x', '192.0.2.1', 'req-1', '{"k":"v"}', $5) RETURNING id`, workspace, actor, action, targetType, at).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	aEvent := insert(workspaceA, adminID, "test.member.changed", "member", base)
	aOutsider := insert(workspaceA, outsiderID, "test.member.removed", "member", base.Add(time.Minute))
	aGone := insert(workspaceA, "00000000-0000-7000-8000-000000000001", "test.plugin.installed", "plugin", base.Add(2*time.Minute))
	bEvent := insert(workspaceB, ownerID, "test.member.changed", "member", base)
	instEvent := insert(nil, ownerID, "test.instance.invite", "invite", base)

	list := func(c *client, path string, q url.Values, want int) map[string]any {
		t.Helper()
		code, body, _ := c.do("GET", path+"?"+q.Encode(), "", nil)
		if code != want {
			t.Fatalf("GET %s?%s: %d %v, want %d", path, q.Encode(), code, body, want)
		}
		return body
	}
	ids := func(body map[string]any) []string {
		var out []string
		for _, item := range body["items"].([]any) {
			out = append(out, item.(map[string]any)["id"].(string))
		}
		return out
	}
	test := url.Values{"action": {"test."}}

	t.Run("authorization", func(t *testing.T) {
		for _, c := range []*client{owner, admin} {
			if got := ids(list(c, a+"/audit-events", test, 200)); !slices.Equal(got, []string{aGone, aOutsider, aEvent}) {
				t.Fatalf("workspace a events: %v", got)
			}
		}
		for _, c := range []*client{member, guest} { // member is also an instance admin
			if body := list(c, a+"/audit-events", nil, 403); body["code"] != "forbidden" {
				t.Fatalf("member/guest: %v", body)
			}
		}
		if body := list(bot, a+"/audit-events", nil, 403); body["code"] != "token_not_allowed" {
			t.Fatalf("token: %v", body)
		}
		if body := list(bot, "/api/v4/admin/audit-events", nil, 403); body["code"] != "token_not_allowed" {
			t.Fatalf("token admin: %v", body)
		}
		list(outsider, a+"/audit-events", nil, 404)
		list(admin, b+"/audit-events", nil, 404)
		list(owner, "/api/v4/workspaces/00000000-0000-7000-8000-000000000002/audit-events", nil, 404)
		if got := ids(list(owner, b+"/audit-events", test, 200)); !slices.Equal(got, []string{bEvent}) {
			t.Fatalf("workspace b events: %v", got)
		}
		list(admin, "/api/v4/admin/audit-events", nil, 403)
		list(outsider, "/api/v4/admin/audit-events", nil, 403)
		for _, c := range []*client{owner, member} {
			if got := ids(list(c, "/api/v4/admin/audit-events", test, 200)); !slices.Equal(got, []string{instEvent}) {
				t.Fatalf("instance events: %v", got)
			}
		}
		// Unfiltered, the instance list holds no workspace's events and a workspace list no
		// other workspace's or instance events.
		all := append(ids(list(owner, "/api/v4/admin/audit-events", url.Values{"limit": {"200"}}, 200)),
			ids(list(owner, b+"/audit-events", url.Values{"limit": {"200"}}, 200))...)
		if slices.Contains(all, aEvent) || slices.Contains(all, aOutsider) || slices.Contains(all, aGone) {
			t.Fatal("workspace a event leaked")
		}
		workspaceAll := ids(list(owner, a+"/audit-events", url.Values{"limit": {"200"}}, 200))
		if slices.Contains(workspaceAll, bEvent) || slices.Contains(workspaceAll, instEvent) {
			t.Fatal("foreign event in workspace a")
		}
	})

	t.Run("row contents", func(t *testing.T) {
		items := list(owner, a+"/audit-events", test, 200)["items"].([]any)
		byID := map[string]map[string]any{}
		for _, item := range items {
			byID[item.(map[string]any)["id"].(string)] = item.(map[string]any)
		}
		e := byID[aEvent]
		if e["actorId"] != adminID || e["actorDisplayName"] != "Invitee" || e["action"] != "test.member.changed" || e["targetType"] != "member" ||
			e["targetId"] != "x" || e["requestId"] != "req-1" || e["details"].(map[string]any)["k"] != "v" {
			t.Fatalf("event: %v", e)
		}
		for _, item := range items { // client addresses stay with instance administrators
			if _, ok := item.(map[string]any)["clientIp"]; ok {
				t.Fatalf("workspace route returned clientIp: %v", item)
			}
		}
		// Actors who are not members of this workspace have no display name.
		for _, id := range []string{aOutsider, aGone} {
			if _, ok := byID[id]["actorDisplayName"]; ok || byID[id]["actorId"] == nil {
				t.Fatalf("non-member actor: %v", byID[id])
			}
		}
		inst := list(owner, "/api/v4/admin/audit-events", test, 200)["items"].([]any)[0].(map[string]any)
		if inst["actorDisplayName"] != "Owner" || inst["clientIp"] != "192.0.2.1" {
			t.Fatalf("instance event: %v", inst)
		}
		// An instance administrator who acted in a workspace without being a member is named
		// and marked (ADR 0098); members, instance administrators among them, are not marked.
		adminEvent := insert(workspaceB, memberID, "check.project.deleted", "project", base)
		memberEvent := insert(workspaceB, ownerID, "check.project.purged", "project", base.Add(time.Minute))
		byID = map[string]map[string]any{}
		for _, item := range list(owner, b+"/audit-events", url.Values{"action": {"check."}}, 200)["items"].([]any) {
			byID[item.(map[string]any)["id"].(string)] = item.(map[string]any)
		}
		if e := byID[adminEvent]; e["actorDisplayName"] != "Invitee" || e["actorInstanceAdmin"] != true {
			t.Fatalf("instance administrator's event: %v", e)
		}
		if e := byID[memberEvent]; e["actorDisplayName"] != "Owner" || e["actorInstanceAdmin"] != nil {
			t.Fatalf("member's event: %v", e)
		}
		if e := byID[aEvent]; e["actorInstanceAdmin"] != nil {
			t.Fatalf("member's event marked: %v", e)
		}
		if inst["actorInstanceAdmin"] != nil {
			t.Fatalf("instance route marks the actor: %v", inst)
		}
	})

	t.Run("filters", func(t *testing.T) {
		cases := []struct {
			q    url.Values
			want []string
		}{
			{url.Values{"action": {"test.member."}}, []string{aOutsider, aEvent}},
			{url.Values{"action": {"test.member.removed"}}, []string{aOutsider}},
			{url.Values{"action": {"test.%"}}, nil},
			{url.Values{"action": {"test."}, "actor": {adminID}}, []string{aEvent}},
			{url.Values{"action": {"test."}, "targetType": {"plugin"}}, []string{aGone}},
			{url.Values{"action": {"test."}, "from": {base.Add(time.Minute).Format(time.RFC3339)}}, []string{aGone, aOutsider}},
			{url.Values{"action": {"test."}, "to": {base.Add(time.Minute).Format(time.RFC3339)}}, []string{aEvent}},
			{url.Values{"action": {"test."}, "from": {base.Format(time.RFC3339)}, "to": {base.Add(2 * time.Minute).Format(time.RFC3339)}}, []string{aOutsider, aEvent}},
		}
		for _, c := range cases {
			if got := ids(list(owner, a+"/audit-events", c.q, 200)); !slices.Equal(got, c.want) {
				t.Errorf("%s: %v, want %v", c.q.Encode(), got, c.want)
			}
		}
		if got := ids(list(owner, "/api/v4/admin/audit-events", url.Values{"action": {"test."}, "targetType": {"member"}}, 200)); got != nil {
			t.Errorf("instance targetType: %v", got)
		}
		for _, q := range []url.Values{{"action": {strings.Repeat("a", 101)}}, {"targetType": {strings.Repeat("t", 101)}}} {
			if body := list(owner, a+"/audit-events", q, 422); body["code"] != "invalid_audit_query" {
				t.Errorf("%v: %v", q, body)
			}
		}
	})

	t.Run("paging", func(t *testing.T) {
		page := base.Add(time.Hour)
		var want []string // newest first; two pairs share a timestamp
		for i := range 6 {
			id := insert(workspaceA, adminID, "test.page", "page", page.Add(time.Duration(5-i/2*2)*time.Second))
			want = append(want, id)
		}
		// Within a shared timestamp the larger id comes first.
		for i := 0; i < len(want); i += 2 {
			if want[i] < want[i+1] {
				want[i], want[i+1] = want[i+1], want[i]
			}
		}
		var got []string
		q := url.Values{"action": {"test.page"}, "limit": {"2"}}
		for n := 0; ; n++ {
			body := list(admin, a+"/audit-events", q, 200)
			got = append(got, ids(body)...)
			if n == 0 { // inserts between pages: a newer row is not seen, an older one is
				insert(workspaceA, adminID, "test.page", "page", page.Add(time.Hour))
				want = append(want, insert(workspaceA, adminID, "test.page", "page", page.Add(-time.Hour)))
			}
			next, ok := body["nextCursor"].(string)
			if !ok {
				break
			}
			q.Set("cursor", next)
		}
		if !slices.Equal(got, want) {
			t.Fatalf("pages: %v, want %v", got, want)
		}

		if _, err := d.Owner.Exec(ctx, `INSERT INTO audit_events (workspace_id, action, occurred_at)
			SELECT $1, 'test.bulk', $2::timestamptz + n * interval '1 second' FROM generate_series(1, 210) n`, workspaceA, base); err != nil {
			t.Fatal(err)
		}
		bulk := url.Values{"action": {"test.bulk"}}
		if body := list(owner, a+"/audit-events", bulk, 200); len(ids(body)) != 50 || body["nextCursor"] == nil {
			t.Fatalf("default page: %d", len(ids(body)))
		}
		bulk.Set("limit", "200")
		if body := list(owner, a+"/audit-events", bulk, 200); len(ids(body)) != 200 || body["nextCursor"] == nil {
			t.Fatalf("max page: %d", len(ids(body)))
		}
		// A cursor whose time is outside years 1-9999 (PostgreSQL would fail on it).
		farCursor := func(micros uint64) string {
			return base64.RawURLEncoding.EncodeToString(append(binary.BigEndian.AppendUint64(nil, micros), make([]byte, 16)...))
		}
		tooLate := uint64(time.Date(10000, 1, 1, 0, 0, 0, 0, time.UTC).UnixMicro())
		tooEarly := uint64(time.Date(0, 12, 31, 0, 0, 0, 0, time.UTC).UnixMicro())
		for _, bad := range []url.Values{{"limit": {"201"}}, {"limit": {"0"}}, {"cursor": {"garbage"}}, {"cursor": {"AAAAAAAAAAAAAAAAAAAAAA"}},
			{"cursor": {farCursor(tooLate)}}, {"cursor": {farCursor(tooEarly)}}, {"cursor": {farCursor(1 << 63)}}} {
			for _, path := range []string{a + "/audit-events", "/api/v4/admin/audit-events"} {
				if body := list(owner, path, bad, 422); body["code"] != "invalid_audit_query" {
					t.Errorf("%s %v: %v", path, bad, body)
				}
			}
		}
	})
	t.Run("cursor from another workspace", func(t *testing.T) {
		older := insert(workspaceB, ownerID, "test.cross", "member", base.Add(-time.Hour))
		insert(workspaceA, adminID, "test.cross", "member", base.Add(-2*time.Hour))
		body := list(owner, a+"/audit-events", url.Values{"action": {"test."}, "limit": {"1"}}, 200)
		q := url.Values{"cursor": {body["nextCursor"].(string)}, "limit": {"200"}}
		got := ids(list(owner, b+"/audit-events", q, 200))
		bRows := ids(list(owner, b+"/audit-events", url.Values{"limit": {"200"}}, 200))
		if !slices.Contains(got, older) {
			t.Fatalf("workspace b rows before the cursor missing: %v", got)
		}
		for _, id := range got {
			if !slices.Contains(bRows, id) {
				t.Fatalf("workspace a cursor on workspace b returned %s", id)
			}
		}
	})

	t.Run("revoked access", func(t *testing.T) {
		ex, exID := registerWorkspaceMember(t, owner, a, "ex-admin@example.test", "admin")
		list(ex, a+"/audit-events", nil, 200)
		if _, err := d.Owner.Exec(ctx, `UPDATE workspace_memberships SET role = 'member' WHERE user_id = $1`, exID); err != nil {
			t.Fatal(err)
		}
		if body := list(ex, a+"/audit-events", nil, 403); body["code"] != "forbidden" {
			t.Fatalf("demoted workspace admin: %v", body)
		}
		if _, err := d.Owner.Exec(ctx, `UPDATE workspace_memberships SET role = 'admin' WHERE user_id = $1`, exID); err != nil {
			t.Fatal(err)
		}
		if _, err := d.Owner.Exec(ctx, `UPDATE users SET status = 'disabled' WHERE id = $1`, exID); err != nil {
			t.Fatal(err)
		}
		if body := list(ex, a+"/audit-events", nil, 401); body["code"] != "unauthenticated" {
			t.Fatalf("disabled workspace admin: %v", body)
		}

		inst, instID := registerWorkspaceMember(t, owner, a, "inst@example.test", "member")
		if _, err := d.Owner.Exec(ctx, `UPDATE users SET is_instance_admin = true WHERE id = $1`, instID); err != nil {
			t.Fatal(err)
		}
		list(inst, "/api/v4/admin/audit-events", nil, 200)
		if _, err := d.Owner.Exec(ctx, `UPDATE users SET is_instance_admin = false WHERE id = $1`, instID); err != nil {
			t.Fatal(err)
		}
		if body := list(inst, "/api/v4/admin/audit-events", nil, 403); body["code"] != "forbidden" {
			t.Fatalf("demoted instance admin: %v", body)
		}
		if _, err := d.Owner.Exec(ctx, `UPDATE users SET is_instance_admin = true, status = 'disabled' WHERE id = $1`, instID); err != nil {
			t.Fatal(err)
		}
		if body := list(inst, "/api/v4/admin/audit-events", nil, 401); body["code"] != "unauthenticated" {
			t.Fatalf("disabled instance admin: %v", body)
		}
	})

	t.Run("rate limit", func(t *testing.T) {
		flood, _ := registerWorkspaceMember(t, owner, a, "flood@example.test", "admin")
		for range 60 {
			list(flood, a+"/audit-events", url.Values{"limit": {"1"}}, 200)
		}
		_, body, res := flood.do("GET", a+"/audit-events", "", nil)
		if res.StatusCode != 429 || body["code"] != "rate_limited" || res.Header.Get("Retry-After") == "" {
			t.Fatalf("61st request: %d %v", res.StatusCode, body)
		}
	})
}

// Access and project changes record what changed (QA A03-4): old and new roles, who got or
// lost which grant, the visibility change, and the project's key and name for archive,
// delete, undelete and purge; undeleting is not logged as unarchiving.
func TestAuditDetailsOfAccessChanges(t *testing.T) {
	t.Parallel()
	d, owner, a, _, _ := bootServer(t, httpserver.Deps{})
	ctx := t.Context()
	_, memberID := registerWorkspaceMember(t, owner, a, "member@example.test", "member")
	project := createProjectFixture(t, owner, a, "eng", "ENG", "Engineering")
	details := func(action, target string) string {
		t.Helper()
		var out string
		if err := d.Owner.QueryRow(ctx, `SELECT details::text FROM audit_events WHERE action = $1 AND target_id = $2 ORDER BY occurred_at DESC, id DESC LIMIT 1`,
			action, target).Scan(&out); err != nil {
			t.Fatalf("%s on %s: %v", action, target, err)
		}
		return out
	}
	request := func(want int, method, path, versioned string, body map[string]string) {
		t.Helper()
		workspaceRequest(t, owner, want, method, path, body, workspacePrecondition(workspaceVersion(t, owner, versioned)))
	}

	request(200, "PATCH", a+"/members/"+memberID, a, map[string]string{"role": "admin"})
	if got := details("workspace.member_role_changed", memberID); got != `{"to": "admin", "from": "member"}` {
		t.Fatalf("role change: %s", got)
	}
	grant := grantFixture(t, owner, project, memberID, "contributor")
	want := `{"role": "contributor", "userId": "` + memberID + `"}`
	if got := details("project.grant_created", leafID(project)); got != want {
		t.Fatalf("grant created: %s", got)
	}
	revokeGrantFixture(t, owner, project, grant)
	if got := details("project.grant_revoked", leafID(project)); got != want {
		t.Fatalf("grant revoked: %s", got)
	}
	request(200, "PATCH", project, project, map[string]string{"visibility": "workspace"})
	if got := details("project.updated", leafID(project)); got != `{"name": false, "visibility": {"to": "workspace", "from": "private"}}` {
		t.Fatalf("visibility change: %s", got)
	}
	label := `{"key": "ENG", "name": "Engineering"}`
	request(200, "POST", project+"/archive", project, nil)
	request(200, "POST", project+"/restore", project, nil)
	for _, action := range []string{"project.archived", "project.restored"} {
		if got := details(action, leafID(project)); got != label {
			t.Fatalf("%s: %s", action, got)
		}
	}
	workspaceRequest(t, owner, 204, "DELETE", project, nil, sameOrigin)
	workspaceRequest(t, owner, 204, "POST", project+"/undelete", nil, sameOrigin)
	workspaceRequest(t, owner, 204, "DELETE", project, nil, sameOrigin)
	workspaceRequest(t, owner, 204, "POST", project+"/purge", nil, sameOrigin)
	for _, action := range []string{"project.deleted", "project.undeleted", "project.purged"} {
		if got := details(action, leafID(project)); got != label {
			t.Fatalf("%s: %s", action, got)
		}
	}
	if n := count(t, d, `SELECT count(*) FROM audit_events WHERE action = 'project.restored' AND target_id = $1`, leafID(project)); n != 1 {
		t.Fatalf("undelete logged as unarchive: %d project.restored rows", n)
	}
}

//go:build integration

package httpserver_test

import (
	"context"
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"schoty/internal/httpserver"
	"schoty/internal/realtime"

	"github.com/coder/websocket"
)

type stream struct {
	t    *testing.T
	conn *websocket.Conn
	log  []string // every message received, to check for leaks
}

func bootRealtimeServer(t *testing.T, presenceTTL time.Duration) (*client, string) {
	t.Helper()
	hub := realtime.NewHub(presenceTTL)
	go hub.Run(t.Context())
	_, owner, workspace, _, _ := bootServer(t, httpserver.Deps{Hub: hub, EventHeartbeat: 300 * time.Millisecond})
	return owner, workspace
}

func dialStream(t *testing.T, c *client, from string) (*websocket.Conn, *http.Response, error) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	header := http.Header{"Origin": {from}}
	if c.cookie != "" {
		header.Set("Cookie", c.cookie)
	}
	return websocket.Dial(ctx, "ws"+strings.TrimPrefix(c.srv.URL, "http")+"/api/v4/events", &websocket.DialOptions{HTTPHeader: header})
}

func openStream(t *testing.T, c *client, workspace string) *stream {
	t.Helper()
	conn, _, err := dialStream(t, c, origin)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.CloseNow() })
	s := &stream{t: t, conn: conn}
	if hello := s.next("hello"); hello["heartbeatMs"] == nil {
		t.Fatalf("missing hello settings: %v", hello)
	}
	if workspace != "" {
		s.subscribe(workspace, nil)
	}
	return s
}

func (s *stream) send(v any) {
	s.t.Helper()
	raw, _ := json.Marshal(v)
	if err := s.conn.Write(s.t.Context(), websocket.MessageText, raw); err != nil {
		s.t.Fatal(err)
	}
}

func (s *stream) subscribe(workspace string, cursor any) map[string]any {
	s.t.Helper()
	body := map[string]any{"type": "subscribe", "workspace": leafID(workspace)}
	if cursor != nil {
		body["cursor"] = cursor
	}
	s.send(body)
	return s.next("subscribed")
}

// next returns the next message of one of the wanted types. It skips heartbeats,
// presence updates, and events: staging is asynchronous, so events committed
// before a subscription may still arrive after it.
func (s *stream) next(types ...string) map[string]any {
	s.t.Helper()
	ctx, cancel := context.WithTimeout(s.t.Context(), 5*time.Second)
	defer cancel()
	for {
		_, raw, err := s.conn.Read(ctx)
		if err != nil {
			s.t.Fatalf("waiting for %v: %v", types, err)
		}
		s.log = append(s.log, string(raw))
		var m map[string]any
		if err := json.Unmarshal(raw, &m); err != nil {
			s.t.Fatal(err)
		}
		if slices.Contains(types, m["type"].(string)) {
			m["raw"] = string(raw)
			return m
		}
		if m["type"] != "heartbeat" && m["type"] != "presence" && m["type"] != "event" {
			s.t.Fatalf("unexpected %v while waiting for %v", m, types)
		}
	}
}

// event waits for the next event about resource, skipping other events.
func (s *stream) event(resource string) map[string]any {
	s.t.Helper()
	for {
		if m := s.next("event"); m["resourceId"] == resource {
			return m
		}
	}
}

func (s *stream) leaked(needles ...string) bool {
	for _, raw := range s.log {
		for _, needle := range needles {
			if strings.Contains(raw, needle) {
				return true
			}
		}
	}
	return false
}

func TestEventStreamDeliveryReplayAndRevocation(t *testing.T) {
	t.Parallel()
	owner, workspace := bootRealtimeServer(t, time.Minute)
	member, memberID := registerWorkspaceMember(t, owner, workspace, "member@example.com", "member")
	visible := createProjectFixture(t, owner, workspace, "visible", "VIS", "Visible")
	memberGrant := grantFixture(t, owner, visible, memberID, "contributor")
	secret := createProjectFixture(t, owner, workspace, "secret", "SEC", "Secret")
	beacon := createProjectFixture(t, owner, workspace, "beacon", "BEACON", "Beacon")
	workspaceRequest(t, owner, 200, "PATCH", beacon, map[string]string{"visibility": "workspace"}, workspacePrecondition(workspaceVersion(t, owner, beacon)))

	if _, res, err := dialStream(t, member, "https://evil.test"); err == nil || res == nil || res.StatusCode != 403 {
		t.Fatalf("cross-site handshake accepted: %v", err)
	}
	if _, res, err := dialStream(t, &client{t: t, srv: member.srv}, origin); err == nil || res == nil || res.StatusCode != 401 {
		t.Fatalf("anonymous handshake accepted: %v", err)
	}

	live := openStream(t, member, workspace)
	hiddenIssue, _ := createGraphIssue(t, owner, workspace, secret, "Secret-title", nil)
	shown, shownPath := createGraphIssue(t, owner, workspace, visible, "Shown", nil)
	created := live.event(shown["id"].(string))
	if created["eventType"] != "issue.created" || created["version"] != float64(1) || created["cursor"] == "" ||
		live.leaked(hiddenIssue["id"].(string), leafID(secret), "Secret", "Shown") {
		t.Fatalf("event leaked or lacked metadata: %v", created["raw"])
	}

	// Resume after a disconnect replays what happened in between.
	_ = live.conn.Close(websocket.StatusNormalClosure, "")
	issueRequest(t, owner, 200, "PATCH", shownPath, fieldObject{"title": "Shown again"}, `"1"`, "")
	resumed := openStream(t, member, "")
	if ack := resumed.subscribe(workspace, created["cursor"]); ack["reason"] != "resumed" {
		t.Fatalf("cursor not accepted: %v", ack)
	}
	if updated := resumed.event(shown["id"].(string)); updated["eventType"] != "issue.updated" || updated["version"] != float64(2) {
		t.Fatalf("replay missed the update: %v", updated)
	}

	// A cursor is bound to its user and session.
	ownerStream := openStream(t, owner, "")
	ownerStream.send(map[string]any{"type": "subscribe", "workspace": leafID(workspace), "cursor": created["cursor"]})
	if resync := ownerStream.next("resync_required"); resync["reason"] != "cursor_invalid" {
		t.Fatalf("foreign cursor accepted: %v", resync)
	}
	ownerStream.next("subscribed")
	ownerStream.send(map[string]any{"type": "subscribe", "workspace": leafID(workspace), "cursor": "AAAA"})
	ownerStream.next("resync_required")
	ownerStream.next("subscribed")

	// Losing project access tells the client to discard cached data.
	revokeGrantFixture(t, owner, visible, memberGrant)
	if resync := resumed.next("resync_required"); resync["reason"] != "access_changed" {
		t.Fatalf("access change not signaled: %v", resync)
	}
	issueRequest(t, owner, 200, "PATCH", shownPath, fieldObject{"title": "Hidden now"}, `"2"`, "")
	marker, _ := createGraphIssue(t, owner, workspace, beacon, "Marker", nil)
	resumed.event(marker["id"].(string))
	afterRevoke := slices.IndexFunc(resumed.log, func(raw string) bool { return strings.Contains(raw, "access_changed") })
	for _, raw := range resumed.log[afterRevoke:] {
		if strings.Contains(raw, shown["id"].(string)) {
			t.Fatal("event delivered after access was revoked")
		}
	}

	// Removing the member ends the stream.
	workspaceRequest(t, owner, 204, "DELETE", workspace+"/members/"+memberID, nil, workspacePrecondition(workspaceVersion(t, owner, workspace)))
	resumed.next("permission_revoked")
	if _, _, err := resumed.conn.Read(t.Context()); websocket.CloseStatus(err) != 4403 {
		t.Fatalf("revoked stream stayed open: %v", err)
	}
}

func TestEventStreamSessionRevocationAndForeignWorkspace(t *testing.T) {
	t.Parallel()
	owner, workspace := bootRealtimeServer(t, time.Minute)
	member, _ := registerWorkspaceMember(t, owner, workspace, "member@example.com", "member")
	other, _ := workspaceRequest(t, owner, 201, "POST", "/api/v4/workspaces", map[string]string{"slug": "third-workspace", "name": "Third"}, sameOrigin)

	s := openStream(t, member, "")
	s.send(map[string]any{"type": "subscribe", "workspace": other["id"]})
	s.next("permission_revoked")
	s.subscribe(workspace, nil)
	if code, _, _ := member.do("POST", "/api/v4/auth/logout", "", sameOrigin); code != 204 {
		t.Fatal("logout failed")
	}
	// The next heartbeat re-verifies the session.
	s.next("permission_revoked")
}

func TestEventStreamPresence(t *testing.T) {
	// Serial (ADR 0200): asserts presence drops within 900 ms.
	owner, workspace := bootRealtimeServer(t, 1200*time.Millisecond)
	member, memberID := registerWorkspaceMember(t, owner, workspace, "member@example.com", "member")
	project := createProjectFixture(t, owner, workspace, "visible", "VIS", "Visible")
	grantFixture(t, owner, project, memberID, "contributor")
	secret := createProjectFixture(t, owner, workspace, "secret", "SEC", "Secret")
	issue, issuePath := createGraphIssue(t, owner, workspace, project, "Shared", nil)
	hidden, _ := createGraphIssue(t, owner, workspace, secret, "Hidden", nil)

	a := openStream(t, owner, workspace)
	b := openStream(t, member, workspace)
	viewers := func(m map[string]any) []string {
		var names []string
		for _, v := range m["viewers"].([]any) {
			names = append(names, v.(map[string]any)["displayName"].(string))
		}
		slices.Sort(names)
		return names
	}
	a.send(map[string]any{"type": "presence", "issueId": issue["id"]})
	if got := viewers(a.next("presence")); !slices.Equal(got, []string{"Owner"}) {
		t.Fatalf("first viewer: %v", got)
	}
	b.send(map[string]any{"type": "presence", "issueId": issue["id"]})
	if got := viewers(a.next("presence")); !slices.Equal(got, []string{"Invitee", "Owner"}) {
		t.Fatalf("second viewer not shown: %v", got)
	}
	b.next("presence")

	// An inaccessible issue is refused without revealing its viewers.
	b.send(map[string]any{"type": "presence", "issueId": hidden["id"]})
	if denied := b.next("error"); denied["code"] != "presence_denied" || denied["issueId"] != hidden["id"] {
		t.Fatalf("presence on hidden issue: %v", denied)
	}
	if got := viewers(a.next("presence")); !slices.Equal(got, []string{"Owner"}) {
		t.Fatalf("denied viewer kept presence: %v", got)
	}

	// Presence expires without heartbeats.
	b.send(map[string]any{"type": "presence", "issueId": issue["id"]})
	if got := viewers(a.next("presence")); len(got) != 2 {
		t.Fatalf("viewer did not rejoin: %v", got)
	}
	deadline := time.Now().Add(1200 * time.Millisecond)
	for time.Now().Before(deadline) {
		a.send(map[string]any{"type": "presence", "issueId": issue["id"]})
		time.Sleep(300 * time.Millisecond)
	}
	for {
		if got := viewers(a.next("presence")); slices.Equal(got, []string{"Owner"}) {
			break
		}
	}

	// Moving the issue to a project the member cannot read drops the member's presence
	// at once (the move wakes the stream), not after the TTL.
	b.send(map[string]any{"type": "presence", "issueId": issue["id"]})
	if got := viewers(a.next("presence")); len(got) != 2 {
		t.Fatalf("viewer did not rejoin: %v", got)
	}
	moved := time.Now()
	issueRequest(t, owner, 200, "POST", issuePath+"/move", fieldObject{"projectId": leafID(secret)}, `"1"`, "move-hidden")
	if denied := b.next("error"); denied["code"] != "presence_denied" || denied["issueId"] != issue["id"] {
		t.Fatalf("moved issue kept presence: %v", denied)
	}
	if got := viewers(a.next("presence")); !slices.Equal(got, []string{"Owner"}) {
		t.Fatalf("hidden viewer still listed: %v", got)
	}
	if time.Since(moved) > 900*time.Millisecond {
		t.Fatalf("presence dropped only after %v", time.Since(moved))
	}
}

// A03-14 (ADR 0098): deleting a workspace ends its members' open streams at once, as
// removing a member does, not at the next heartbeat.
func TestEventStreamEndsWhenWorkspaceDeleted(t *testing.T) {
	// Serial (ADR 0200): asserts the stream ends within 2 s.
	hub := realtime.NewHub(time.Minute)
	go hub.Run(t.Context())
	d, owner, a, b, _ := bootServer(t, httpserver.Deps{Hub: hub, EventHeartbeat: 30 * time.Second})
	member, _ := registerWorkspaceMember(t, owner, a, "member@example.test", "member")
	// An instance administrator who is not a member deletes it (ADR 0082).
	admin, adminID := registerWorkspaceMember(t, owner, b, "admin@example.test", "member")
	if _, err := d.Owner.Exec(t.Context(), `UPDATE users SET is_instance_admin = true WHERE id = $1`, adminID); err != nil {
		t.Fatal(err)
	}
	live := openStream(t, member, a)
	time.Sleep(time.Second) // earlier events have been dispatched, so only the deletion can wake the stream
	start := time.Now()
	workspaceRequest(t, admin, 204, "DELETE", a, nil, sameOrigin)
	m := live.next("permission_revoked")
	if m["workspace"] != leafID(a) || time.Since(start) > 2*time.Second {
		t.Fatalf("stream after %v: %v", time.Since(start), m)
	}
	if _, _, err := live.conn.Read(t.Context()); websocket.CloseStatus(err) != 4403 {
		t.Fatalf("stream of a deleted workspace stayed open: %v", err)
	}
}

// A17-7 (ADR 0155): a grant that changes only what the person may do in a project they could already read still tells
// their open tabs to refetch, so the new rights show without a reload.
func TestEventStreamSignalsRoleOnlyGrantChange(t *testing.T) {
	t.Parallel()
	owner, workspace := bootRealtimeServer(t, time.Minute)
	member, memberID := registerWorkspaceMember(t, owner, workspace, "role-only@example.com", "member")
	open := createProjectFixture(t, owner, workspace, "open", "OPEN", "Open")
	workspaceRequest(t, owner, 200, "PATCH", open, map[string]string{"visibility": "workspace"}, workspacePrecondition(workspaceVersion(t, owner, open)))
	live := openStream(t, member, workspace)
	grant := grantFixture(t, owner, open, memberID, "manager")
	if resync := live.next("resync_required"); resync["reason"] != "access_changed" {
		t.Fatalf("role-only grant not signaled: %v", resync)
	}
	revokeGrantFixture(t, owner, open, grant)
	if resync := live.next("resync_required"); resync["reason"] != "access_changed" {
		t.Fatalf("role-only revoke not signaled: %v", resync)
	}
}

// ADR 0023: access changed while the client was disconnected is reported when it resumes; an unchanged one is not.
func TestEventStreamReportsAccessChangedWhileAway(t *testing.T) {
	t.Parallel()
	owner, workspace := bootRealtimeServer(t, time.Minute)
	member, memberID := registerWorkspaceMember(t, owner, workspace, "away@example.com", "member")
	kept := createProjectFixture(t, owner, workspace, "kept", "KEPT", "Kept")
	lost := createProjectFixture(t, owner, workspace, "lost", "LOST", "Lost")
	grantFixture(t, owner, kept, memberID, "viewer")
	grant := grantFixture(t, owner, lost, memberID, "viewer")
	first := openStream(t, member, "")
	ack := first.subscribe(workspace, nil)
	_ = first.conn.Close(websocket.StatusNormalClosure, "")

	same := openStream(t, member, "")
	if ack = same.subscribe(workspace, ack["cursor"]); ack["reason"] != "resumed" {
		t.Fatalf("cursor not accepted: %v", ack)
	}
	issue, _ := createGraphIssue(t, owner, workspace, kept, "Marker", nil)
	marker := same.event(issue["id"].(string))
	if same.leaked("resync_required") {
		t.Fatalf("a resume without a change resynchronized: %v", same.log)
	}
	_ = same.conn.Close(websocket.StatusNormalClosure, "")

	revokeGrantFixture(t, owner, lost, grant)
	back := openStream(t, member, "")
	// Not told yet when the connection drops again: the cursor of the acknowledgement still says so.
	if ack = back.subscribe(workspace, marker["cursor"]); ack["reason"] != "resumed" {
		t.Fatalf("cursor not accepted: %v", ack)
	}
	_ = back.conn.Close(websocket.StatusNormalClosure, "")
	again := openStream(t, member, "")
	again.subscribe(workspace, ack["cursor"])
	resync := again.next("resync_required")
	if resync["reason"] != "access_changed" {
		t.Fatalf("access changed while away not reported: %v", resync)
	}
	_ = again.conn.Close(websocket.StatusNormalClosure, "")
	told := openStream(t, member, "")
	told.subscribe(workspace, resync["cursor"])
	issue, _ = createGraphIssue(t, owner, workspace, kept, "Marker-2", nil)
	told.event(issue["id"].(string))
	if told.leaked("resync_required") {
		t.Fatalf("the change was reported twice: %v", told.log)
	}
}

// P01-019, P21-018: revoking a session, signing out everywhere and an administrator disabling the account end the person's
// open streams at once, not at the next heartbeat; another person's stream goes on.
func TestEventStreamEndsWithItsSession(t *testing.T) {
	// Serial (ADR 0200): asserts the stream ends within 2 s.
	hub := realtime.NewHub(time.Minute)
	go hub.Run(t.Context())
	_, owner, workspace, _, _ := bootServer(t, httpserver.Deps{Hub: hub, EventHeartbeat: 30 * time.Second})
	signIn := func(email string) *client {
		c := &client{t: t, srv: owner.srv}
		_, res := workspaceRequest(t, c, 200, "POST", "/api/v4/auth/login", map[string]string{"email": email, "password": workspaceFixturePassword}, sameOrigin)
		c.cookie = strings.SplitN(res.Header.Get("Set-Cookie"), ";", 2)[0]
		return c
	}
	for _, end := range []struct {
		name string
		by   func(t *testing.T, member *client, id string)
	}{
		{"other sessions revoked", func(t *testing.T, member *client, _ string) {
			workspaceRequest(t, member, 200, "POST", "/api/v4/me/sessions/revoke-others", nil, sameOrigin)
		}},
		{"signed out by an administrator", func(t *testing.T, _ *client, id string) {
			workspaceRequest(t, owner, 204, "POST", "/api/v4/admin/users/"+id+"/sign-out", nil, sameOrigin)
		}},
		{"account disabled", func(t *testing.T, _ *client, id string) {
			workspaceRequest(t, owner, 204, "PATCH", "/api/v4/admin/users/"+id, map[string]string{"status": "disabled"}, sameOrigin)
		}},
	} {
		t.Run(end.name, func(t *testing.T) {
			email := strings.ReplaceAll(end.name, " ", "-") + "@example.test"
			first, id := registerWorkspaceMember(t, owner, workspace, email, "member")
			live, other := openStream(t, signIn(email), workspace), openStream(t, owner, workspace)
			time.Sleep(time.Second) // earlier events have been dispatched, so only the session's end can wake the stream
			start := time.Now()
			end.by(t, first, id)
			if m := live.next("permission_revoked"); m["workspace"] != leafID(workspace) || time.Since(start) > 2*time.Second {
				t.Fatalf("stream after %v: %v", time.Since(start), m)
			}
			if _, _, err := live.conn.Read(t.Context()); websocket.CloseStatus(err) != 4403 {
				t.Fatalf("stream of an ended session stayed open: %v", err)
			}
			other.send(map[string]any{"type": "presence", "issueId": nil})
			other.subscribe(workspace, nil)
		})
	}
}

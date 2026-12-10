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
	return websocket.Dial(ctx, "ws"+strings.TrimPrefix(c.srv.URL, "http")+"/api/v2/events", &websocket.DialOptions{HTTPHeader: header})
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
	owner, workspace := bootRealtimeServer(t, time.Minute)
	member, memberID := registerWorkspaceMember(t, owner, workspace, "member@example.com", "member")
	team := createTeamFixture(t, owner, workspace, "engineering", "Engineering")
	privateTeam := createTeamFixture(t, owner, workspace, "security", "Security")
	putTeamFixture(t, owner, workspace, team, memberID, "member")
	visible := createProjectFixture(t, owner, workspace, team, "visible", "VIS", "Visible")
	secret := createProjectFixture(t, owner, workspace, privateTeam, "secret", "SEC", "Secret")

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
	workspaceRequest(t, owner, 204, "DELETE", workspace+"/teams/"+team+"/members/"+memberID, nil, workspacePrecondition(workspaceVersion(t, owner, workspace+"/teams/"+team)))
	if resync := resumed.next("resync_required"); resync["reason"] != "access_changed" {
		t.Fatalf("access change not signaled: %v", resync)
	}
	issueRequest(t, owner, 200, "PATCH", shownPath, fieldObject{"title": "Hidden now"}, `"2"`, "")
	marker := createTeamFixture(t, owner, workspace, "marker", "Marker")
	resumed.event(marker)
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
	owner, workspace := bootRealtimeServer(t, time.Minute)
	member, _ := registerWorkspaceMember(t, owner, workspace, "member@example.com", "member")
	other, _ := workspaceRequest(t, owner, 201, "POST", "/api/v2/workspaces", map[string]string{"slug": "third-workspace", "name": "Third"}, sameOrigin)

	s := openStream(t, member, "")
	s.send(map[string]any{"type": "subscribe", "workspace": other["id"]})
	s.next("permission_revoked")
	s.subscribe(workspace, nil)
	if code, _, _ := member.do("POST", "/api/v2/auth/logout", "", sameOrigin); code != 204 {
		t.Fatal("logout failed")
	}
	// The next heartbeat re-verifies the session.
	s.next("permission_revoked")
}

func TestEventStreamPresence(t *testing.T) {
	owner, workspace := bootRealtimeServer(t, 1200*time.Millisecond)
	member, memberID := registerWorkspaceMember(t, owner, workspace, "member@example.com", "member")
	team := createTeamFixture(t, owner, workspace, "engineering", "Engineering")
	privateTeam := createTeamFixture(t, owner, workspace, "security", "Security")
	putTeamFixture(t, owner, workspace, team, memberID, "member")
	project := createProjectFixture(t, owner, workspace, team, "visible", "VIS", "Visible")
	secret := createProjectFixture(t, owner, workspace, privateTeam, "secret", "SEC", "Secret")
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
	if denied := b.next("error"); denied["code"] != "presence_denied" {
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

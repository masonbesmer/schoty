//go:build integration

package httpserver_test

import (
	"fmt"
	"testing"
	"time"

	"schoty/internal/httpserver"
	"schoty/internal/realtime"

	"github.com/google/uuid"
)

func inbox(t *testing.T, c *client, workspace, query string) ([]map[string]any, float64) {
	t.Helper()
	body, _ := issueRequest(t, c, 200, "GET", workspace+"/notifications"+query, nil, "", "")
	var out []map[string]any
	for _, n := range body["items"].([]any) {
		out = append(out, n.(map[string]any))
	}
	return out, body["unreadCount"].(float64)
}

func kinds(items []map[string]any) []string {
	var out []string
	for _, n := range items {
		out = append(out, n["kind"].(string))
	}
	return out
}

func TestNotifications(t *testing.T) {
	t.Parallel()
	hub := realtime.NewHub(time.Minute)
	go hub.Run(t.Context())
	_, owner, a, b, ownerID := bootServer(t, httpserver.Deps{Hub: hub, EventHeartbeat: 300 * time.Millisecond})
	member, memberID := registerWorkspaceMember(t, owner, a, "member@example.test", "member")
	second, secondID := registerWorkspaceMember(t, owner, a, "second@example.test", "member")
	bystander, _ := registerWorkspaceMember(t, owner, a, "bystander@example.test", "member")
	outsider, _ := registerWorkspaceMember(t, owner, b, "outsider@example.test", "member")
	project := createProjectFixture(t, owner, a, "eng", "ENG", "Engineering")
	grantFixture(t, owner, project, memberID, "contributor")
	secondGrant := grantFixture(t, owner, project, secondID, "contributor")
	memberStream := openStream(t, member, a)
	bystanderStream := openStream(t, bystander, a)

	// Assignment notifies the assignee, never the actor.
	issue, _ := issueRequest(t, owner, 201, "POST", a+"/issues", map[string]any{"projectId": leafID(project), "title": "Fix login",
		"assigneeIds": []string{ownerID, memberID}}, "", "create")
	id := a + "/issues/" + issue["id"].(string)
	items, unread := inbox(t, member, a, "")
	if len(items) != 1 || items[0]["kind"] != "assigned" || items[0]["issueKey"] != "ENG-1" || items[0]["actorName"] == nil || unread != 1 {
		t.Fatalf("assignment: %v %v", items, unread)
	}
	if ev := memberStream.event(items[0]["id"].(string)); ev["eventType"] != "notification.created" {
		t.Fatalf("recipient event: %v", ev)
	}
	if own, _ := inbox(t, owner, a, ""); len(own) != 0 {
		t.Fatalf("actor notified: %v", own)
	}

	// A comment mentioning the member: one mention, no second "commented" for the same comment.
	mention := fieldObject{"type": "mention", "attrs": fieldObject{"id": memberID, "label": "Member"}}
	issueRequest(t, owner, 201, "POST", id+"/comments", fieldObject{"body": document(paragraph(richText("Can you look? "), mention))}, `"1"`, "c1")
	items, unread = inbox(t, member, a, "")
	if fmt.Sprint(kinds(items)) != "[mentioned assigned]" || unread != 2 || items[0]["commentId"] == nil {
		t.Fatalf("mention: %v", kinds(items))
	}
	// Adding the second person: only the newly added assignee hears about it.
	current, _ := issueRequest(t, owner, 200, "GET", id, nil, "", "")
	issueRequest(t, owner, 200, "PATCH", id, map[string]any{"assigneeIds": []string{ownerID, memberID, secondID}}, fmt.Sprintf(`"%v"`, current["version"]), "")
	if got, _ := inbox(t, member, a, ""); len(got) != 2 {
		t.Fatalf("existing assignee notified again: %v", kinds(got))
	}
	// The member comments: the creator and the other assignee are told, the author is not.
	current, _ = issueRequest(t, owner, 200, "GET", id, nil, "", "")
	issueRequest(t, member, 201, "POST", id+"/comments", fieldObject{"body": document(paragraph(richText("Done")))}, fmt.Sprintf(`"%v"`, current["version"]), "c2")
	if got, _ := inbox(t, owner, a, ""); fmt.Sprint(kinds(got)) != "[commented]" {
		t.Fatalf("creator: %v", kinds(got))
	}
	if got, _ := inbox(t, second, a, ""); fmt.Sprint(kinds(got)) != "[commented assigned]" {
		t.Fatalf("second assignee: %v", kinds(got))
	}
	// The second person turns comment notifications off.
	prefs, _ := issueRequest(t, second, 200, "PUT", a+"/notification-preferences", map[string]any{"items": []any{map[string]any{"kind": "commented", "inApp": false, "email": false}}}, "", "")
	if prefs["emailAvailable"] != false {
		t.Fatalf("email without SMTP: %v", prefs)
	}
	issueRequest(t, second, 422, "PUT", a+"/notification-preferences", map[string]any{"items": []any{map[string]any{"kind": "nope", "inApp": true, "email": true}}}, "", "")
	// Transition: every watcher except the actor, regardless of comment preferences.
	current, _ = issueRequest(t, owner, 200, "GET", id, nil, "", "")
	issueRequest(t, owner, 200, "POST", id+"/transition", map[string]any{"transitionId": "00000000-0000-4000-8000-000000000001"}, fmt.Sprintf(`"%v"`, current["version"]), "t1")
	current, _ = issueRequest(t, owner, 200, "GET", id, nil, "", "")
	issueRequest(t, member, 201, "POST", id+"/comments", fieldObject{"body": document(paragraph(richText("Again")))}, fmt.Sprintf(`"%v"`, current["version"]), "c3")
	if got, _ := inbox(t, second, a, ""); fmt.Sprint(kinds(got)) != "[status_changed commented assigned]" {
		t.Fatalf("second after preference: %v", kinds(got))
	}

	// Filters, read state, read-all.
	items, unread = inbox(t, member, a, "?unread=true&kind=status_changed")
	if len(items) != 1 || unread != 3 {
		t.Fatalf("filter: %v %v", kinds(items), unread)
	}
	// A status change names the status the issue moved to (A17-13).
	if name, _ := items[0]["message"].(string); name == "" {
		t.Fatalf("status change without the status: %v", items[0])
	}
	n := a + "/notifications/" + items[0]["id"].(string)
	read, _ := issueRequest(t, member, 200, "PUT", n, map[string]any{"read": true}, "", "")
	if read["readAt"] == nil {
		t.Fatal("not marked read")
	}
	// The recipient's other tabs hear of read changes (QA A09-3).
	// (Skip the events of its creation that may still be queued.)
	ev := memberStream.event(items[0]["id"].(string))
	for ev["eventType"] == "notification.created" {
		ev = memberStream.event(items[0]["id"].(string))
	}
	if ev["eventType"] != "notification.read_changed" || ev["resourceType"] != "notification" {
		t.Fatalf("read change event: %v", ev)
	}
	issueRequest(t, second, 404, "PUT", n, map[string]any{"read": true}, "", "")
	issueRequest(t, outsider, 404, "PUT", b+"/notifications/"+items[0]["id"].(string), map[string]any{"read": true}, "", "")
	issueRequest(t, outsider, 404, "GET", a+"/notifications", nil, "", "")
	if _, unread = inbox(t, member, a, ""); unread != 2 {
		t.Fatalf("unread after mark: %v", unread)
	}
	// Several at once (P04-018): what is not in the caller's inbox is left out, whoever's it is.
	items, _ = inbox(t, member, a, "?unread=true")
	ids := []any{items[0]["id"], items[1]["id"]}
	for _, c := range []struct {
		who  *client
		ids  []any
		read bool
		want float64
	}{{second, ids, true, 0}, {member, ids, true, 2}, {member, ids, true, 0}, {member, append(ids, uuid.NewString()), false, 2}} {
		out, _ := issueRequest(t, c.who, 200, "PUT", a+"/notifications", map[string]any{"ids": c.ids, "read": c.read}, "", "")
		if out["updated"] != c.want {
			t.Fatalf("mark several %+v: %v", c.ids, out)
		}
	}
	for range 2 {
		if ev := memberStream.event(memberID); ev["eventType"] != "notification.all_read" {
			t.Fatalf("mark several event: %v", ev)
		}
	}
	issueRequest(t, member, 422, "PUT", a+"/notifications", map[string]any{"ids": []any{}, "read": true}, "", "")
	issueRequest(t, outsider, 404, "PUT", a+"/notifications", map[string]any{"ids": ids, "read": true}, "", "")

	all, _ := issueRequest(t, member, 200, "POST", a+"/notifications/read-all", nil, "", "")
	if all["updated"] != float64(2) {
		t.Fatalf("read-all: %v", all)
	}
	if ev := memberStream.event(memberID); ev["eventType"] != "notification.all_read" || ev["resourceType"] != "notification" {
		t.Fatalf("read-all event: %v", ev)
	}
	// Paging.
	page, _ := issueRequest(t, second, 200, "GET", a+"/notifications?limit=2", nil, "", "")
	rest, _ := issueRequest(t, second, 200, "GET", a+"/notifications?limit=2&cursor="+page["nextCursor"].(string), nil, "", "")
	if len(page["items"].([]any)) != 2 || len(rest["items"].([]any)) != 1 {
		t.Fatal("paging")
	}

	// Losing access hides existing notifications and their count, and stops new ones.
	revokeGrantFixture(t, owner, project, secondGrant)
	if got, unread := inbox(t, second, a, ""); len(got) != 0 || unread != 0 {
		t.Fatalf("revoked user still sees %v (%v unread)", kinds(got), unread)
	}
	current, _ = issueRequest(t, owner, 200, "GET", id, nil, "", "")
	issueRequest(t, member, 201, "POST", id+"/comments", fieldObject{"body": document(paragraph(richText("After")))}, fmt.Sprintf(`"%v"`, current["version"]), "c4")
	grantFixture(t, owner, project, secondID, "contributor")
	if got, _ := inbox(t, second, a, ""); len(got) != 3 {
		t.Fatalf("no notification may be written while access is revoked: %v", kinds(got))
	}
	// Nobody else received notification events (read a couple of heartbeats to drain).
	bystanderStream.next("heartbeat")
	bystanderStream.next("heartbeat")
	if bystanderStream.leaked("notification.created", "notification.read_changed", "notification.all_read") {
		t.Fatal("bystander received a notification event")
	}
}

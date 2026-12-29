//go:build integration

package httpserver_test

import (
	"fmt"
	"testing"
	"time"

	"schoty/internal/httpserver"
	"schoty/internal/realtime"
)

// ADR 0212: a person snoozes a notification until a time or archives it (Done). Both are theirs alone, leave the inbox and
// its counts, can be taken back, and a snooze comes back unread by time alone.
func TestNotificationSnoozeAndArchive(t *testing.T) {
	t.Parallel()
	hub := realtime.NewHub(time.Minute)
	go hub.Run(t.Context())
	db, owner, a, b, _ := bootServer(t, httpserver.Deps{Hub: hub, EventHeartbeat: 300 * time.Millisecond})
	member, memberID := registerWorkspaceMember(t, owner, a, "member@example.test", "member")
	second, secondID := registerWorkspaceMember(t, owner, a, "second@example.test", "member")
	outsider, _ := registerWorkspaceMember(t, owner, b, "outsider@example.test", "member")
	project := createProjectFixture(t, owner, a, "eng", "ENG", "Engineering")
	grant := grantFixture(t, owner, project, memberID, "contributor")
	grantFixture(t, owner, project, secondID, "contributor")
	stream := openStream(t, member, a)

	var paths []string
	for at := range 4 {
		issue, _ := issueRequest(t, owner, 201, "POST", a+"/issues", map[string]any{"projectId": leafID(project), "title": fmt.Sprintf("Task %d", at),
			"assigneeIds": []string{memberID, secondID}}, "", fmt.Sprintf("create-%d", at))
		paths = append(paths, a+"/issues/"+issue["id"].(string))
	}
	page := func(query string) map[string]any {
		t.Helper()
		body, _ := issueRequest(t, member, 200, "GET", a+"/notifications"+query, nil, "", "")
		return body
	}
	ids := func(body map[string]any) []string {
		var out []string
		for _, item := range body["items"].([]any) {
			out = append(out, item.(map[string]any)["id"].(string))
		}
		return out
	}
	counts := func(query string, want string) map[string]any {
		t.Helper()
		body := page(query)
		if got := fmt.Sprint(len(body["items"].([]any)), " total=", body["total"], " unread=", body["unreadCount"]); got != want {
			t.Fatalf("%s: %s, want %s", query, got, want)
		}
		return body
	}
	dashboard := func() any {
		d, _ := issueRequest(t, member, 200, "GET", a+"/me/dashboard?timeZone=UTC", nil, "", "")
		return d["unreadNotifications"]
	}
	inbox := counts("", "4 total=4 unread=4")
	all := ids(inbox) // newest first
	one := a + "/notifications/"
	n0, n1, n2, n3 := all[0], all[1], all[2], all[3]
	// Totals follow the filters, by the same rules as the items.
	counts("?limit=1", "1 total=4 unread=4")
	counts("?kind=assigned&unread=true", "4 total=4 unread=4")

	// Snooze: out of the inbox and its counts, listed under Snoozed with its time, the next return said.
	until := time.Now().Add(2 * time.Hour).UTC().Truncate(time.Second)
	snoozed, _ := issueRequest(t, member, 200, "PUT", one+n0, map[string]any{"snoozedUntil": until.Format(time.RFC3339)}, "", "")
	if snoozed["snoozedUntil"] != until.Format(time.RFC3339) || snoozed["readAt"] != nil || snoozed["archivedAt"] != nil {
		t.Fatalf("snoozed: %v", snoozed)
	}
	// The recipient's other tabs hear of it (after the events of its creation that may still be queued).
	ev := stream.event(n0)
	for ev["eventType"] == "notification.created" {
		ev = stream.event(n0)
	}
	if ev["eventType"] != "notification.state_changed" || ev["resourceType"] != "notification" {
		t.Fatalf("snooze event: %v", ev)
	}
	inbox = counts("", "3 total=3 unread=3")
	if inbox["nextReturnAt"] != until.Format(time.RFC3339) {
		t.Fatalf("next return: %v", inbox["nextReturnAt"])
	}
	list := counts("?state=snoozed", "1 total=1 unread=3")
	if item := list["items"].([]any)[0].(map[string]any); item["id"] != n0 || item["snoozedUntil"] == nil {
		t.Fatalf("snoozed list: %v", item)
	}
	if got := dashboard(); got != float64(3) {
		t.Fatalf("My work counts a snoozed one: %v", got)
	}
	// Reading it while it sleeps does not keep it read when it comes back.
	issueRequest(t, member, 200, "PUT", one+n0, map[string]any{"read": true}, "", "")
	// Two hours pass (the clock of the stored times moves back): the snooze ended a minute ago, after it was read, so it is back
	// in the inbox, unread, with no snooze time.
	if _, err := db.Owner.Exec(t.Context(), `UPDATE notifications SET snoozed_until = statement_timestamp() - interval '1 minute',
		read_at = read_at - interval '2 hours' WHERE id = $1`, n0); err != nil {
		t.Fatal(err)
	}
	inbox = counts("", "4 total=4 unread=4")
	back := inbox["items"].([]any)[0].(map[string]any)
	if back["id"] != n0 || back["readAt"] != nil || back["snoozedUntil"] != nil || inbox["nextReturnAt"] != nil {
		t.Fatalf("returned: %v (next %v)", back, inbox["nextReturnAt"])
	}
	counts("?state=snoozed", "0 total=0 unread=4")
	if got := dashboard(); got != float64(4) {
		t.Fatalf("My work after the return: %v", got)
	}
	// Read after its return, it stays read.
	if read, _ := issueRequest(t, member, 200, "PUT", one+n0, map[string]any{"read": true}, "", ""); read["readAt"] == nil {
		t.Fatalf("read after return: %v", read)
	}
	counts("", "4 total=4 unread=3")

	// Undo a snooze: ending it puts back the read state it had.
	issueRequest(t, member, 200, "PUT", one+n0, map[string]any{"snoozedUntil": until.Format(time.RFC3339)}, "", "")
	counts("", "3 total=3 unread=3")
	undone, _ := issueRequest(t, member, 200, "PUT", one+n0, map[string]any{"snoozedUntil": nil}, "", "")
	if undone["readAt"] == nil || undone["snoozedUntil"] != nil {
		t.Fatalf("snooze undone: %v", undone)
	}
	counts("", "4 total=4 unread=3")

	// Archive (Done): out of the inbox and its counts, under Archived; again is a no-op; back again with Undo.
	archived, _ := issueRequest(t, member, 200, "PUT", one+n1, map[string]any{"archived": true}, "", "")
	if archived["archivedAt"] == nil {
		t.Fatalf("archived: %v", archived)
	}
	again, _ := issueRequest(t, member, 200, "PUT", one+n1, map[string]any{"archived": true}, "", "")
	if again["archivedAt"] != archived["archivedAt"] {
		t.Fatalf("archiving twice moved the time: %v then %v", archived["archivedAt"], again["archivedAt"])
	}
	counts("", "3 total=3 unread=2")
	counts("?state=archived", "1 total=1 unread=2")
	counts("?state=archived&unread=true", "1 total=1 unread=2")
	issueRequest(t, member, 200, "PUT", one+n1, map[string]any{"archived": false}, "", "")
	counts("", "4 total=4 unread=3")
	counts("?state=archived", "0 total=0 unread=3")
	// Snoozing an archived one moves it to Snoozed; archiving a snoozed one ends the snooze.
	issueRequest(t, member, 200, "PUT", one+n1, map[string]any{"archived": true}, "", "")
	moved, _ := issueRequest(t, member, 200, "PUT", one+n1, map[string]any{"snoozedUntil": until.Format(time.RFC3339)}, "", "")
	if moved["archivedAt"] != nil || moved["snoozedUntil"] == nil {
		t.Fatalf("archived then snoozed: %v", moved)
	}
	moved, _ = issueRequest(t, member, 200, "PUT", one+n1, map[string]any{"archived": true}, "", "")
	if moved["archivedAt"] == nil || moved["snoozedUntil"] != nil {
		t.Fatalf("snoozed then archived: %v", moved)
	}

	// Several at once, and Mark all read only in the state shown.
	out, _ := issueRequest(t, member, 200, "PUT", a+"/notifications", map[string]any{"ids": []string{n2, n3}, "archived": true}, "", "")
	if out["updated"] != float64(2) {
		t.Fatalf("archive several: %v", out)
	}
	if out, _ = issueRequest(t, member, 200, "PUT", a+"/notifications", map[string]any{"ids": []string{n2, n3}, "archived": true}, "", ""); out["updated"] != float64(0) {
		t.Fatalf("archive several again: %v", out)
	}
	counts("?state=archived", "3 total=3 unread=0")
	marked, _ := issueRequest(t, member, 200, "POST", a+"/notifications/read-all?state=inbox", nil, "", "")
	if marked["updated"] != float64(0) {
		t.Fatalf("read-all in the inbox touched other states: %v", marked)
	}
	if marked, _ = issueRequest(t, member, 200, "POST", a+"/notifications/read-all?state=archived", nil, "", ""); marked["updated"] != float64(3) {
		t.Fatalf("read-all in Archived: %v", marked)
	}
	counts("?state=archived&unread=true", "0 total=0 unread=0")

	// A new notification about an archived one's issue arrives in the inbox as usual.
	current, _ := issueRequest(t, owner, 200, "GET", paths[0], nil, "", "")
	issueRequest(t, owner, 201, "POST", paths[0]+"/comments", fieldObject{"body": document(paragraph(richText("Ping "),
		fieldObject{"type": "mention", "attrs": fieldObject{"id": memberID, "label": "Member"}}))}, fmt.Sprintf(`"%v"`, current["version"]), "mention")
	inbox = counts("", "2 total=2 unread=1")
	if kind := inbox["items"].([]any)[0].(map[string]any)["kind"]; kind != "mentioned" {
		t.Fatalf("new notification: %v", kind)
	}

	// Refusals: nothing to change, a snooze in the past or too far ahead, snoozed and archived at once, an unknown state.
	issueRequest(t, member, 422, "PUT", one+n0, map[string]any{}, "", "")
	issueRequest(t, member, 422, "PUT", one+n0, map[string]any{"snoozedUntil": time.Now().Add(-time.Minute).UTC().Format(time.RFC3339)}, "", "")
	issueRequest(t, member, 422, "PUT", one+n0, map[string]any{"snoozedUntil": time.Now().AddDate(1, 1, 0).UTC().Format(time.RFC3339)}, "", "")
	issueRequest(t, member, 422, "PUT", one+n0, map[string]any{"snoozedUntil": until.Format(time.RFC3339), "archived": true}, "", "")
	issueRequest(t, member, 422, "PUT", a+"/notifications", map[string]any{"ids": []string{n0}}, "", "")
	issueRequest(t, member, 422, "GET", a+"/notifications?state=later", nil, "", "")
	issueRequest(t, member, 422, "POST", a+"/notifications/read-all?state=later", nil, "", "")

	// Only the recipient sees or changes their notifications: another member, another workspace.
	for _, body := range []map[string]any{{"archived": true}, {"snoozedUntil": until.Format(time.RFC3339)}, {"read": false}} {
		issueRequest(t, second, 404, "PUT", one+n0, body, "", "")
		issueRequest(t, outsider, 404, "PUT", one+n0, body, "", "")
		issueRequest(t, outsider, 404, "PUT", b+"/notifications/"+n0, body, "", "")
	}
	if out, _ = issueRequest(t, second, 200, "PUT", a+"/notifications", map[string]any{"ids": []string{n0, n1}, "archived": true}, "", ""); out["updated"] != float64(0) {
		t.Fatalf("another person's notifications changed: %v", out)
	}
	issueRequest(t, outsider, 404, "GET", a+"/notifications?state=archived", nil, "", "")
	if body, _ := issueRequest(t, second, 200, "GET", a+"/notifications?state=archived", nil, "", ""); len(body["items"].([]any)) != 0 {
		t.Fatalf("another person's archive: %v", body)
	}
	// Losing the project hides them in every state, as it does in the inbox, and they cannot be changed.
	revokeGrantFixture(t, owner, project, grant)
	for _, state := range []string{"inbox", "snoozed", "archived"} {
		counts("?state="+state, "0 total=0 unread=0")
	}
	issueRequest(t, member, 404, "PUT", one+n1, map[string]any{"archived": false}, "", "")
}

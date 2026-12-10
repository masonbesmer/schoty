//go:build integration

package httpserver_test

import (
	"context"
	"fmt"
	"slices"
	"sync/atomic"
	"testing"
	"time"

	"schoty/internal/httpserver"
	"schoty/internal/mail"
	"schoty/internal/mail/mailtest"
	"schoty/internal/realtime"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

func TestNotificationRulesAndWatching(t *testing.T) {
	d, owner, a, b, _ := bootServer(t, httpserver.Deps{})
	alice, aliceID := registerWorkspaceMember(t, owner, a, "alice@example.test", "member")
	bob, bobID := registerWorkspaceMember(t, owner, a, "bob@example.test", "member")
	carol, carolID := registerWorkspaceMember(t, owner, a, "carol@example.test", "member")
	outsider, _ := registerWorkspaceMember(t, owner, b, "outsider@example.test", "member")
	team := createTeamFixture(t, owner, a, "eng", "Engineering")
	eng := createProjectFixture(t, owner, a, team, "eng", "ENG", "Engineering")
	opsTeam := createTeamFixture(t, owner, a, "ops", "Operations")
	ops := createProjectFixture(t, owner, a, opsTeam, "ops", "OPS", "Operations")
	for _, id := range []string{aliceID, bobID, carolID} {
		putTeamFixture(t, owner, a, team, id, "member")
	}
	rules := a + "/me/notification-rules"
	engRule, opsRule := rules+"/projects/"+leafID(eng), rules+"/projects/"+leafID(ops)
	n := 0
	key := func() string { n++; return fmt.Sprint("k-", n) }
	comment := func(path, text string, nodes ...fieldObject) {
		t.Helper()
		issueRequest(t, owner, 201, "POST", path+"/comments", fieldObject{"body": document(paragraph(append([]fieldObject{richText(text)}, nodes...)...))}, issueTag(t, owner, path), key())
	}
	transition := func(path string) {
		t.Helper()
		issueRequest(t, owner, 200, "POST", path+"/transition", fieldObject{"transitionId": "00000000-0000-4000-8000-000000000001"}, issueTag(t, owner, path), key())
	}
	got := func(c *client) []string {
		t.Helper()
		items, _ := inbox(t, c, a, "")
		return kinds(items)
	}
	expect := func(c *client, name string, want ...string) {
		t.Helper()
		if k := got(c); !slices.Equal(k, want) {
			t.Fatalf("%s: %v, want %v", name, k, want)
		}
	}

	// Rules: own only, readable projects only, validated.
	if out, _ := issueRequest(t, alice, 200, "GET", rules, nil, "", ""); len(out["items"].([]any)) != 0 {
		t.Fatalf("no rules: %v", out)
	}
	if out, _ := issueRequest(t, alice, 200, "PUT", engRule, fieldObject{"level": "all"}, "", ""); out["level"] != "all" || out["projectId"] != leafID(eng) {
		t.Fatalf("set: %v", out)
	}
	issueRequest(t, alice, 404, "PUT", opsRule, fieldObject{"level": "all"}, "", "")
	issueRequest(t, alice, 404, "DELETE", opsRule, nil, "", "")
	issueRequest(t, alice, 422, "PUT", engRule, fieldObject{"level": "loud"}, "", "")
	issueRequest(t, outsider, 404, "GET", rules, nil, "", "")
	issueRequest(t, outsider, 404, "PUT", engRule, fieldObject{"level": "all"}, "", "")
	if out, _ := issueRequest(t, bob, 200, "GET", rules, nil, "", ""); len(out["items"].([]any)) != 0 {
		t.Fatalf("another user's rules: %v", out)
	}
	if out, _ := issueRequest(t, alice, 200, "GET", rules, nil, "", ""); len(out["items"].([]any)) != 1 {
		t.Fatalf("own rules: %v", out)
	}

	// all: created, commented and status_changed for every readable issue; participating bob hears nothing.
	_, e1 := createGraphIssue(t, owner, a, eng, "First", nil)
	comment(e1, "Hello")
	transition(e1)
	expect(alice, "all", "status_changed", "commented", "created")
	expect(bob, "participating bystander")
	// A rule left on a project she cannot read (written directly) produces nothing.
	if _, err := d.Owner.Exec(t.Context(), `INSERT INTO notification_rules (workspace_id, user_id, project_id, level) VALUES ($1, $2, $3, 'all')`,
		leafID(a), aliceID, leafID(ops)); err != nil {
		t.Fatal(err)
	}
	if out, _ := issueRequest(t, alice, 200, "GET", rules, nil, "", ""); len(out["items"].([]any)) != 1 {
		t.Fatalf("rule of an unreadable project listed: %v", out)
	}
	_, o1 := createGraphIssue(t, owner, a, ops, "OpsOne", nil)
	comment(o1, "Ops")
	expect(alice, "unreadable project", "status_changed", "commented", "created")

	// Watching: 404 for unreadable and foreign issues; idempotent; watcher hears comments,
	// status changes and approvals on a participating project.
	watch := func(path string) string { return path + "/watch" }
	for _, m := range []string{"GET", "PUT", "DELETE"} {
		issueRequest(t, bob, 404, m, watch(o1), nil, "", "")
		issueRequest(t, outsider, 404, m, watch(e1), nil, "", "")
	}
	_, e2 := createGraphIssue(t, owner, a, eng, "Second", fieldObject{"assigneeIds": []string{carolID}})
	if out, _ := issueRequest(t, bob, 200, "GET", watch(e2), nil, "", ""); out["watching"] != false {
		t.Fatalf("watch state: %v", out)
	}
	issueRequest(t, bob, 200, "PUT", watch(e2), nil, "", "")
	if out, _ := issueRequest(t, bob, 200, "PUT", watch(e2), nil, "", ""); out["watching"] != true {
		t.Fatalf("watch: %v", out)
	}
	comment(e2, "Watched")
	issueRequest(t, owner, 200, "POST", e2+"/approvals", nil, issueTag(t, owner, e2), "")
	expect(bob, "watcher", "approved", "commented")

	// mute: watcher and assignee keep only mentioned and assigned.
	issueRequest(t, bob, 200, "PUT", engRule, fieldObject{"level": "mute"}, "", "")
	issueRequest(t, carol, 200, "PUT", engRule, fieldObject{"level": "mute"}, "", "")
	comment(e2, "Muted")
	transition(e2)
	expect(bob, "muted watcher", "approved", "commented")
	expect(carol, "muted assignee", "approved", "commented", "assigned")
	comment(e2, "Ping ", fieldObject{"type": "mention", "attrs": fieldObject{"id": carolID, "label": "Carol"}})
	createGraphIssue(t, owner, a, eng, "Third", fieldObject{"assigneeIds": []string{carolID}})
	expect(carol, "muted mention and assignment", "assigned", "mentioned", "approved", "commented", "assigned")
	issueRequest(t, bob, 204, "DELETE", engRule, nil, "", "")
	comment(e2, "Unmuted")
	expect(bob, "unmuted watcher", "commented", "approved", "commented")

	// Channel preferences still apply to watchers.
	issueRequest(t, bob, 200, "PUT", a+"/notification-preferences", fieldObject{"items": []any{fieldObject{"kind": "commented", "inApp": false, "email": false}}}, "", "")
	comment(e2, "Quiet")
	expect(bob, "preference off", "commented", "approved", "commented")
	if c := count(t, d, `SELECT count(*) FROM notifications WHERE recipient_id = $1`, bobID); c != 3 {
		t.Fatalf("rows for bob: %d", c)
	}
	if out, _ := issueRequest(t, bob, 200, "DELETE", watch(e2), nil, "", ""); out["watching"] != false {
		t.Fatalf("unwatch: %v", out)
	}

	// Access lost: no delivery despite the rule and the watch.
	issueRequest(t, alice, 200, "PUT", watch(e1), nil, "", "")
	before := count(t, d, `SELECT count(*) FROM notifications WHERE recipient_id = $1`, aliceID)
	workspaceRequest(t, owner, 204, "DELETE", a+"/teams/"+team+"/members/"+aliceID, nil, workspacePrecondition(workspaceVersion(t, owner, a+"/teams/"+team)))
	issueRequest(t, alice, 404, "GET", watch(e1), nil, "", "")
	if out, _ := issueRequest(t, alice, 200, "GET", rules, nil, "", ""); len(out["items"].([]any)) != 0 {
		t.Fatalf("rules after losing access: %v", out)
	}
	comment(e1, "Gone")
	createGraphIssue(t, owner, a, eng, "Fourth", nil)
	if c := count(t, d, `SELECT count(*) FROM notifications WHERE recipient_id = $1`, aliceID); c != before {
		t.Fatalf("delivered after access lost: %d, was %d", c, before)
	}
	// Leaving the workspace removes rules and watches.
	kept := `SELECT (SELECT count(*) FROM notification_rules WHERE user_id = $1) + (SELECT count(*) FROM issue_watchers WHERE user_id = $1)`
	if c := count(t, d, kept, aliceID); c != 3 {
		t.Fatalf("rules and watches before leaving: %d", c)
	}
	workspaceRequest(t, owner, 204, "DELETE", a+"/members/"+aliceID, nil, workspacePrecondition(workspaceVersion(t, owner, a)))
	if c := count(t, d, kept, aliceID); c != 0 {
		t.Fatalf("rules and watches left after leaving: %d", c)
	}
}

// bootTracer, when set, traces the queries of the next bootServer's request pool.
var bootTracer pgx.QueryTracer

type queryCounter struct{ n atomic.Int64 }

func (c *queryCounter) TraceQueryStart(ctx context.Context, _ *pgx.Conn, _ pgx.TraceQueryStartData) context.Context {
	c.n.Add(1)
	return ctx
}

func (c *queryCounter) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {}

func TestNotificationRulesChannelsAndAccess(t *testing.T) {
	sink, err := mailtest.Start()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(sink.Close)
	sender, err := mail.New("smtp://schoty@"+sink.Addr, "pw", "Schoty <schoty@example.test>")
	if err != nil {
		t.Fatal(err)
	}
	sender.Roots = sink.Roots
	sandbox, production := startFakeAPNs(t), startFakeAPNs(t)
	hub := realtime.NewHub(time.Minute)
	go hub.Run(t.Context())
	d, owner, a, _, _ := bootServer(t, httpserver.Deps{Mail: sender, Push: testSender(t, sandbox, production), Hub: hub, EventHeartbeat: 300 * time.Millisecond})
	alice, aliceID := registerWorkspaceMember(t, owner, a, "alice@example.test", "member")
	bob, bobID := registerWorkspaceMember(t, owner, a, "bob@example.test", "member")
	reader, readerID := registerWorkspaceMember(t, owner, a, "reader@example.test", "member")
	stranger, strangerID := registerWorkspaceMember(t, owner, a, "stranger@example.test", "member")
	guest, guestID := registerWorkspaceMember(t, owner, a, "guest@example.test", "guest")
	team := createTeamFixture(t, owner, a, "eng", "Engineering")
	eng := createProjectFixture(t, owner, a, team, "eng", "ENG", "Engineering")
	opsTeam := createTeamFixture(t, owner, a, "ops", "Operations")
	ops := createProjectFixture(t, owner, a, opsTeam, "ops", "OPS", "Operations")
	for _, id := range []string{aliceID, bobID, readerID} {
		putTeamFixture(t, owner, a, team, id, "member")
	}
	grantFixture(t, owner, eng, "userId", guestID, "guest-commenter")
	engRule, opsRule := a+"/me/notification-rules/projects/"+leafID(eng), a+"/me/notification-rules/projects/"+leafID(ops)
	n := 0
	key := func() string { n++; return fmt.Sprint("c-", n) }
	comment := func(path string) {
		t.Helper()
		issueRequest(t, owner, 201, "POST", path+"/comments", fieldObject{"body": document(paragraph(richText("Note")))}, issueTag(t, owner, path), key())
	}
	rows := func(user, kind, extra string) int {
		t.Helper()
		return count(t, d, `SELECT count(*) FROM notifications WHERE recipient_id = $1 AND kind = $2 AND `+extra, user, kind)
	}

	// Email: an `all` follower and a watcher with email on get pending email.
	emailOn := fieldObject{"items": []any{fieldObject{"kind": "created", "inApp": true, "email": true}, fieldObject{"kind": "commented", "inApp": true, "email": true}}}
	issueRequest(t, alice, 200, "PUT", a+"/notification-preferences", emailOn, "", "")
	issueRequest(t, bob, 200, "PUT", a+"/notification-preferences", emailOn, "", "")
	issueRequest(t, alice, 200, "PUT", engRule, fieldObject{"level": "all"}, "", "")
	_, e1 := createGraphIssue(t, owner, a, eng, "Mailed", nil)
	issueRequest(t, bob, 200, "PUT", e1+"/watch", nil, "", "")
	comment(e1)
	if rows(aliceID, "created", "email_state = 'pending'") != 1 || rows(aliceID, "commented", "email_state = 'pending'") != 1 || rows(bobID, "commented", "email_state = 'pending'") != 1 {
		t.Fatal("email not queued for follower and watcher")
	}

	// Push: a watcher with push on for comments gets a queued push.
	issueRequest(t, bob, 204, "POST", a+"/me/push-devices", pushBody(hexToken(5), "sandbox"), "", "")
	issueRequest(t, bob, 200, "PUT", a+"/notification-preferences", fieldObject{"items": []any{fieldObject{"kind": "commented", "inApp": true, "email": false, "push": true}}}, "", "")
	queued := func() int {
		return count(t, d, `SELECT count(*) FROM river_job WHERE kind = 'schoty_push_notification' AND state = 'available'`)
	}
	before := queued()
	comment(e1)
	if queued() != before+1 {
		t.Fatalf("push for watcher: %d → %d", before, queued())
	}

	// Watcher gets status changes on a participating project.
	issueRequest(t, owner, 200, "POST", e1+"/transition", fieldObject{"transitionId": "00000000-0000-4000-8000-000000000001"}, issueTag(t, owner, e1), key())
	if rows(bobID, "status_changed", "true") != 1 {
		t.Fatal("watcher missed status change")
	}

	// An `all` follower who is assigned or mentioned at create gets only that.
	mention := fieldObject{"type": "mention", "attrs": fieldObject{"id": aliceID, "label": "Alice"}}
	createGraphIssue(t, owner, a, eng, "AssignedAlice", fieldObject{"assigneeIds": []string{aliceID}})
	createGraphIssue(t, owner, a, eng, "MentionAlice", fieldObject{"description": document(paragraph(richText("Hi "), mention))})
	if rows(aliceID, "created", "true") != 1 || rows(aliceID, "assigned", "true") != 1 || rows(aliceID, "mentioned", "true") != 1 {
		t.Fatalf("created duplicates assigned/mentioned: %v", got(t, alice, a))
	}

	// Mute (agent approval requests survive it: TestAgentProfilesPipelinesRunsAndApprovals).
	issueRequest(t, alice, 200, "PUT", engRule, fieldObject{"level": "mute"}, "", "")
	heard := rows(aliceID, "commented", "true")
	comment(e1)
	if rows(aliceID, "commented", "true") != heard {
		t.Fatal("muted follower got a comment")
	}

	// Watching a trashed issue is 404.
	_, trashed := createGraphIssue(t, owner, a, eng, "Trashed", nil)
	issueRequest(t, bob, 200, "PUT", trashed+"/watch", nil, "", "")
	issueRequest(t, owner, 204, "DELETE", trashed, nil, issueTag(t, owner, trashed), "trash")
	for _, m := range []string{"GET", "PUT", "DELETE"} {
		issueRequest(t, bob, 404, m, trashed+"/watch", nil, "", "")
	}

	// API tokens may not call the new operations.
	_, bot := agentToken(t, owner, a, "Bot", []string{"issues:read", "issues:write"}, eng)
	for _, call := range [][2]string{{"GET", a + "/me/notification-rules"}, {"PUT", engRule}, {"DELETE", engRule}, {"GET", e1 + "/watch"}, {"PUT", e1 + "/watch"}, {"DELETE", e1 + "/watch"}} {
		var body any
		if call[0] == "PUT" && call[1] == engRule {
			body = fieldObject{"level": "all"}
		}
		if out, _ := issueRequest(t, bot, 403, call[0], call[1], body, "", ""); out["code"] != "token_not_allowed" {
			t.Fatalf("%v: %v", call, out)
		}
	}

	// Guests: rules and watches on granted projects only.
	issueRequest(t, guest, 200, "PUT", engRule, fieldObject{"level": "all"}, "", "")
	issueRequest(t, guest, 404, "PUT", opsRule, fieldObject{"level": "all"}, "", "")
	issueRequest(t, guest, 200, "PUT", e1+"/watch", nil, "", "")
	_, o1 := createGraphIssue(t, owner, a, ops, "OpsIssue", nil)
	issueRequest(t, guest, 404, "PUT", o1+"/watch", nil, "", "")

	// DELETE of one's own stored rule works after access is lost; without a stored rule an
	// unreadable or unknown project stays 404 (no existence oracle).
	issueRequest(t, stranger, 404, "DELETE", opsRule, nil, "", "")
	issueRequest(t, stranger, 404, "DELETE", a+"/me/notification-rules/projects/"+uuid.NewString(), nil, "", "")
	issueRequest(t, reader, 200, "PUT", engRule, fieldObject{"level": "all"}, "", "")
	workspaceRequest(t, owner, 204, "DELETE", a+"/teams/"+team+"/members/"+readerID, nil, workspacePrecondition(workspaceVersion(t, owner, a+"/teams/"+team)))
	issueRequest(t, reader, 204, "DELETE", engRule, nil, "", "")
	issueRequest(t, reader, 404, "DELETE", engRule, nil, "", "")

	// No realtime notification for a non-reader with a stale `all` rule.
	if _, err := d.Owner.Exec(t.Context(), `INSERT INTO notification_rules (workspace_id, user_id, project_id, level) VALUES ($1, $2, $3, 'all')`,
		leafID(a), strangerID, leafID(eng)); err != nil {
		t.Fatal(err)
	}
	guestStream, strangerStream := openStream(t, guest, a), openStream(t, stranger, a)
	created, _ := createGraphIssue(t, owner, a, eng, "Streamed", nil)
	ids, _ := inbox(t, guest, a, "?kind=created")
	if len(ids) == 0 || ids[0]["issueId"] != created["id"] {
		t.Fatalf("guest follower: %v", ids)
	}
	guestStream.event(ids[0]["id"].(string))
	strangerStream.next("heartbeat")
	strangerStream.next("heartbeat")
	if strangerStream.leaked("notification.created") || rows(strangerID, "created", "true") != 0 {
		t.Fatal("non-reader notified")
	}
}

func got(t *testing.T, c *client, workspace string) []string {
	t.Helper()
	items, _ := inbox(t, c, workspace, "")
	return kinds(items)
}

// TestNotificationFanOutQueries bounds the fan-out's queries: a bulk status change of N
// issues (one transaction each) with M `all` followers costs the three writes of each
// notification (row, outbox event, its job) plus a few lookups per issue, not per-recipient
// lookups.
func TestNotificationFanOutQueries(t *testing.T) {
	counter := &queryCounter{}
	bootTracer = counter
	t.Cleanup(func() { bootTracer = nil })
	d, owner, a, _, _ := bootServer(t, httpserver.Deps{})
	team := createTeamFixture(t, owner, a, "eng", "Engineering")
	eng := createProjectFixture(t, owner, a, team, "eng", "ENG", "Engineering")
	const issues, followers = 5, 6
	var people []*client
	for i := range followers {
		c, id := registerWorkspaceMember(t, owner, a, fmt.Sprintf("f%d@example.test", i), "member")
		putTeamFixture(t, owner, a, team, id, "member")
		people = append(people, c)
	}
	batch := func(prefix string) []fieldObject {
		var items []fieldObject
		for i := range issues {
			row, _ := createGraphIssue(t, owner, a, eng, fmt.Sprint(prefix, i), nil)
			items = append(items, fieldObject{"id": row["id"], "version": row["version"]})
		}
		return items
	}
	_, probe := createGraphIssue(t, owner, a, eng, "Probe", nil)
	moved, _ := issueRequest(t, owner, 200, "POST", probe+"/transition", fieldObject{"transitionId": "00000000-0000-4000-8000-000000000001"}, issueTag(t, owner, probe), "probe")
	bulk := func(items []fieldObject, k string) int64 {
		t.Helper()
		start := counter.n.Load()
		issueRequest(t, owner, 200, "POST", a+"/issues/bulk", fieldObject{"items": items, "changes": fieldObject{"status": moved["status"]}}, "", k)
		return counter.n.Load() - start
	}
	quiet, loud := batch("Quiet"), batch("Loud")
	base := bulk(quiet, "quiet")
	for _, c := range people {
		issueRequest(t, c, 200, "PUT", a+"/me/notification-rules/projects/"+leafID(eng), fieldObject{"level": "all"}, "", "")
	}
	extra := bulk(loud, "loud") - base
	if n := count(t, d, `SELECT count(*) FROM notifications WHERE kind = 'status_changed'`); n != issues*followers {
		t.Fatalf("notifications: %d", n)
	}
	limit := int64(3*issues*followers + 3*issues)
	t.Logf("fan-out: %d extra queries for %d notifications (limit %d)", extra, issues*followers, limit)
	if extra > limit {
		t.Fatalf("fan-out used %d extra queries for %d notifications, limit %d", extra, issues*followers, limit)
	}
}

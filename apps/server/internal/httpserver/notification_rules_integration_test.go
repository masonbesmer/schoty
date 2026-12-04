//go:build integration

package httpserver_test

import (
	"fmt"
	"slices"
	"testing"

	"schoty/internal/httpserver"
)

func TestNotificationRulesAndWatching(t *testing.T) {
	d, owner, a, b, _ := bootServer(t, httpserver.Deps{})
	alice, aliceID := registerOrgMember(t, owner, a, "alice@example.test", "member")
	bob, bobID := registerOrgMember(t, owner, a, "bob@example.test", "member")
	carol, carolID := registerOrgMember(t, owner, a, "carol@example.test", "member")
	outsider, _ := registerOrgMember(t, owner, b, "outsider@example.test", "member")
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
	if _, err := d.Owner.Exec(t.Context(), `INSERT INTO notification_rules (org_id, user_id, project_id, level) VALUES ($1, $2, $3, 'all')`,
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
	orgRequest(t, owner, 204, "DELETE", a+"/teams/"+team+"/members/"+aliceID, nil, orgPrecondition(orgVersion(t, owner, a+"/teams/"+team)))
	issueRequest(t, alice, 404, "GET", watch(e1), nil, "", "")
	if out, _ := issueRequest(t, alice, 200, "GET", rules, nil, "", ""); len(out["items"].([]any)) != 0 {
		t.Fatalf("rules after losing access: %v", out)
	}
	comment(e1, "Gone")
	createGraphIssue(t, owner, a, eng, "Fourth", nil)
	if c := count(t, d, `SELECT count(*) FROM notifications WHERE recipient_id = $1`, aliceID); c != before {
		t.Fatalf("delivered after access lost: %d, was %d", c, before)
	}
	// Leaving the organization removes rules and watches.
	kept := `SELECT (SELECT count(*) FROM notification_rules WHERE user_id = $1) + (SELECT count(*) FROM issue_watchers WHERE user_id = $1)`
	if c := count(t, d, kept, aliceID); c != 3 {
		t.Fatalf("rules and watches before leaving: %d", c)
	}
	orgRequest(t, owner, 204, "DELETE", a+"/members/"+aliceID, nil, orgPrecondition(orgVersion(t, owner, a)))
	if c := count(t, d, kept, aliceID); c != 0 {
		t.Fatalf("rules and watches left after leaving: %d", c)
	}
}

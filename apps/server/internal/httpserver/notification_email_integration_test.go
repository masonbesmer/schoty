//go:build integration

package httpserver_test

import (
	"net/url"
	"strings"
	"testing"

	"schoty/internal/httpserver"
	"schoty/internal/mail"
	"schoty/internal/mail/mailtest"
	"schoty/internal/tenancy"
)

func TestNotificationEmail(t *testing.T) {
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
	db, owner, a, _, ownerID := bootServer(t, httpserver.Deps{Mail: sender})
	base, _ := url.Parse(origin)
	jobs := tenancy.New(db.App)
	jobs.EnableEmail(sender, base)
	run := func() {
		t.Helper()
		if err := jobs.RunNotificationEmails(t.Context()); err != nil {
			t.Fatal(err)
		}
	}
	member, memberID := registerWorkspaceMember(t, owner, a, "member@example.test", "member")
	_, leaverID := registerWorkspaceMember(t, owner, a, "leaver@example.test", "member")
	team := createTeamFixture(t, owner, a, "eng", "Engineering")
	project := createProjectFixture(t, owner, a, team, "eng", "ENG", "Engineering")
	putTeamFixture(t, owner, a, team, memberID, "member")
	putTeamFixture(t, owner, a, team, leaverID, "member")

	prefs, _ := issueRequest(t, member, 200, "GET", a+"/notification-preferences", nil, "", "")
	if prefs["emailAvailable"] != true {
		t.Fatal("email should be available")
	}
	desc := document(paragraph(richText("SECRET-DESCRIPTION")))
	issueRequest(t, owner, 201, "POST", a+"/issues", map[string]any{"projectId": leafID(project), "title": "Fix login",
		"description": desc, "assigneeIds": []string{memberID, ownerID}}, "", "one")
	run()
	got := sink.Messages()
	if len(got) != 1 || got[0].To[0] != "member@example.test" || !got[0].TLS {
		t.Fatalf("messages: %+v", got)
	}
	data := got[0].Data
	if !strings.Contains(data, "Subject: [ENG-1] Fix login") || !strings.Contains(data, "assigned you to ENG-1: Fix login") ||
		!strings.Contains(data, "issue=ENG-1") || strings.Contains(data, "SECRET-DESCRIPTION") {
		t.Fatalf("message content: %q", data)
	}
	run()
	if len(sink.Messages()) != 1 {
		t.Fatal("email sent twice")
	}

	// Email off for assignments: in-app only.
	issueRequest(t, member, 200, "PUT", a+"/notification-preferences", map[string]any{"items": []any{map[string]any{"kind": "assigned", "inApp": true, "email": false}}}, "", "")
	issueRequest(t, owner, 201, "POST", a+"/issues", map[string]any{"projectId": leafID(project), "title": "Second", "assigneeIds": []string{memberID}}, "", "two")
	run()
	if len(sink.Messages()) != 1 {
		t.Fatal("email sent despite preference")
	}
	if items, _ := inbox(t, member, a, ""); len(items) != 2 {
		t.Fatalf("in-app notification missing: %v", kinds(items))
	}

	// Access revoked between the notification and sending: dropped.
	issueRequest(t, owner, 201, "POST", a+"/issues", map[string]any{"projectId": leafID(project), "title": "Third", "assigneeIds": []string{leaverID}}, "", "three")
	workspaceRequest(t, owner, 204, "DELETE", a+"/teams/"+team+"/members/"+leaverID, nil, workspacePrecondition(workspaceVersion(t, owner, a+"/teams/"+team)))
	run()
	if len(sink.Messages()) != 1 {
		t.Fatal("email sent after access was revoked")
	}

	// A permanent refusal drops the message instead of retrying forever.
	issueRequest(t, member, 200, "PUT", a+"/notification-preferences", map[string]any{"items": []any{map[string]any{"kind": "assigned", "inApp": true, "email": true}}}, "", "")
	issueRequest(t, owner, 201, "POST", a+"/issues", map[string]any{"projectId": leafID(project), "title": "Fourth", "assigneeIds": []string{memberID}}, "", "four")
	sink.Reject = "550 mailbox unavailable"
	if err := jobs.RunNotificationEmails(t.Context()); err == nil {
		t.Fatal("expected the rejection to be reported")
	}
	sink.Reject = ""
	run()
	if len(sink.Messages()) != 1 {
		t.Fatal("rejected email retried")
	}

	// Service identities get in-app notifications only (their addresses are not routable).
	bot, _ := issueRequest(t, owner, 201, "POST", a+"/service-identities", fieldObject{"name": "Bot"}, "", "")
	botID := bot["id"].(string)
	grantFixture(t, owner, project, "userId", botID, "contributor")
	issueRequest(t, owner, 201, "POST", a+"/issues", map[string]any{"projectId": leafID(project), "title": "Fifth", "assigneeIds": []string{botID}}, "", "five")
	run()
	if len(sink.Messages()) != 1 {
		t.Fatal("email sent to a service identity")
	}
	if n := count(t, db, `SELECT count(*) FROM notifications WHERE recipient_id = $1 AND in_app AND email_state = 'none'`, botID); n != 1 {
		t.Fatalf("service identity notification: %d", n)
	}
}

// Without SMTP nothing is queued or sent, and clients are told email is unavailable.
func TestNotificationEmailDisabled(t *testing.T) {
	db, owner, a, _, _ := bootMembershipServer(t)
	member, memberID := registerWorkspaceMember(t, owner, a, "member@example.test", "member")
	team := createTeamFixture(t, owner, a, "eng", "Engineering")
	project := createProjectFixture(t, owner, a, team, "eng", "ENG", "Engineering")
	putTeamFixture(t, owner, a, team, memberID, "member")
	issueRequest(t, owner, 201, "POST", a+"/issues", map[string]any{"projectId": leafID(project), "title": "Fix", "assigneeIds": []string{memberID}}, "", "one")
	var pending int
	if err := db.Owner.QueryRow(t.Context(), `SELECT count(*) FROM notifications WHERE email_state <> 'none'`).Scan(&pending); err != nil || pending != 0 {
		t.Fatalf("queued email without SMTP: %d %v", pending, err)
	}
	if err := tenancy.New(db.App).RunNotificationEmails(t.Context()); err != nil {
		t.Fatal(err)
	}
	prefs, _ := issueRequest(t, member, 200, "GET", a+"/notification-preferences", nil, "", "")
	if prefs["emailAvailable"] != false {
		t.Fatal("email reported available without SMTP")
	}
}

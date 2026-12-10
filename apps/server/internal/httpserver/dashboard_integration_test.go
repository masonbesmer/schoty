//go:build integration

package httpserver_test

import (
	"fmt"
	"testing"
	"time"
)

func titles(v any) []string {
	var out []string
	for _, item := range v.([]any) {
		out = append(out, item.(map[string]any)["title"].(string))
	}
	return out
}

func TestPersonalDashboard(t *testing.T) {
	_, owner, a, b, _ := bootMembershipServer(t)
	member, memberID := registerWorkspaceMember(t, owner, a, "member@example.test", "member")
	outsider, _ := registerWorkspaceMember(t, owner, b, "outsider@example.test", "member")
	team := createTeamFixture(t, owner, a, "eng", "Engineering")
	other := createTeamFixture(t, owner, a, "ops", "Ops")
	project := createProjectFixture(t, owner, a, team, "eng", "ENG", "Engineering")
	second := createProjectFixture(t, owner, a, other, "ops", "OPS", "Ops")
	putTeamFixture(t, owner, a, team, memberID, "member")
	putTeamFixture(t, owner, a, other, memberID, "member")

	const zone = "Pacific/Kiritimati" // UTC+14: "today" is often tomorrow in UTC.
	loc, _ := time.LoadLocation(zone)
	now := time.Now().In(loc)
	day := func(offset int) string { return now.AddDate(0, 0, offset).Format(time.DateOnly) }
	create := func(c *client, p, title string, due *string, key string) map[string]any {
		body := map[string]any{"projectId": leafID(p), "title": title, "assigneeIds": []string{memberID}}
		if due != nil {
			body["dueDate"] = *due
		}
		row, _ := issueRequest(t, c, 201, "POST", a+"/issues", body, "", key)
		return row
	}
	ptr := func(s string) *string { return &s }
	create(owner, project, "Late", ptr(day(-1)), "late")
	create(owner, project, "Today", ptr(day(0)), "today")
	create(owner, project, "Soon", ptr(day(3)), "soon")
	create(owner, project, "Week", ptr(day(7)), "week")
	create(owner, project, "Later", ptr(day(30)), "later")
	create(owner, project, "Someday", nil, "none")
	create(member, project, "Mine", nil, "mine")
	done := create(owner, project, "Finished", ptr(day(0)), "done")
	hidden := create(owner, second, "Hidden later", ptr(day(0)), "hidden")
	_ = hidden
	// Finish one issue through the default workflow.
	id := a + "/issues/" + done["id"].(string)
	for i, transition := range []string{"1", "2", "3"} {
		current, _ := issueRequest(t, owner, 200, "GET", id, nil, "", "")
		issueRequest(t, owner, 200, "POST", id+"/transition", map[string]any{"transitionId": "00000000-0000-4000-8000-00000000000" + transition},
			fmt.Sprintf(`"%v"`, current["version"]), fmt.Sprintf("done-%d", i))
	}
	// Losing access to the second project removes its issues.
	workspaceRequest(t, owner, 204, "DELETE", a+"/teams/"+other+"/members/"+memberID, nil, workspacePrecondition(workspaceVersion(t, owner, a+"/teams/"+other)))

	issueRequest(t, member, 422, "GET", a+"/me/dashboard?timeZone=Mars/Base", nil, "", "")
	issueRequest(t, outsider, 404, "GET", a+"/me/dashboard?timeZone=UTC", nil, "", "")
	d, _ := issueRequest(t, member, 200, "GET", a+"/me/dashboard?timeZone="+zone, nil, "", "")
	want := map[string]string{"today": day(0), "overdue": "[Late]", "dueToday": "[Today]", "upcoming": "[Soon Week]", "later": "[Later Someday Mine]", "createdByMe": "[Mine]"}
	if d["today"] != want["today"] {
		t.Fatalf("today: %v want %v", d["today"], want["today"])
	}
	for _, k := range []string{"overdue", "dueToday", "upcoming", "later", "createdByMe"} {
		if got := fmt.Sprint(titles(d[k])); got != want[k] {
			t.Errorf("%s: %s, want %s", k, got, want[k])
		}
	}
	// 7 assignments + 3 status changes; the notification on the hidden project is not counted.
	if d["unreadNotifications"] != float64(10) {
		t.Errorf("unread: %v", d["unreadNotifications"])
	}
}

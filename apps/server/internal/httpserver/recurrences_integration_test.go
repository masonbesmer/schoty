//go:build integration

package httpserver_test

import (
	"encoding/json"
	"sync"
	"testing"
	"time"

	"schoty/internal/tenancy"
)

type recurrenceFixture struct {
	t         *testing.T
	svc       *tenancy.Service
	owner     *client
	workspace string
}

func (f recurrenceFixture) run(at time.Time) {
	f.t.Helper()
	if err := f.svc.RunDueRecurrences(f.t.Context(), at); err != nil {
		f.t.Fatal(err)
	}
}

// issuesTitled counts issues in the project with exactly this title.
func (f recurrenceFixture) issuesTitled(project, title string) []map[string]any {
	f.t.Helper()
	body, _ := issueRequest(f.t, f.owner, 200, "POST", f.workspace+"/issues/query?limit=100", map[string]any{"filter": map[string]any{"kind": "project", "id": leafID(project)}}, "", "")
	var out []map[string]any
	for _, item := range body["items"].([]any) {
		if issue := item.(map[string]any); issue["title"] == title {
			out = append(out, issue)
		}
	}
	return out
}

func TestRecurringIssues(t *testing.T) {
	db, owner, a, b, _ := bootMembershipServer(t)
	f := recurrenceFixture{t: t, svc: tenancy.New(db.App), owner: owner, workspace: a}
	member, memberID := registerWorkspaceMember(t, owner, a, "member@example.test", "member")
	manager, managerID := registerWorkspaceMember(t, owner, a, "manager@example.test", "member")
	outsider, _ := registerWorkspaceMember(t, owner, b, "outsider@example.test", "member")
	team := createTeamFixture(t, owner, a, "ops", "Ops")
	project := createProjectFixture(t, owner, a, team, "ops", "OPS", "Ops")
	putTeamFixture(t, owner, a, team, memberID, "member")
	grantFixture(t, owner, project, "userId", managerID, "manager")

	tpl, _ := issueRequest(t, owner, 201, "POST", project+"/templates", map[string]any{"name": "Standup", "type": "task", "title": "Standup notes", "dueOffsetDays": 0}, "", "")
	rules := project + "/recurrences"
	daily := map[string]any{"templateId": tpl["id"], "frequency": "daily", "startDate": "2026-01-01", "time": "09:00", "timeZone": "UTC"}

	issueRequest(t, member, 403, "POST", rules, daily, "", "")
	issueRequest(t, outsider, 404, "POST", rules, daily, "", "")
	for name, bad := range map[string]map[string]any{
		"zone":     {"templateId": tpl["id"], "frequency": "daily", "startDate": "2026-01-01", "time": "09:00", "timeZone": "Mars/Base"},
		"local":    {"templateId": tpl["id"], "frequency": "daily", "startDate": "2026-01-01", "time": "09:00", "timeZone": "Local"},
		"byday":    {"templateId": tpl["id"], "frequency": "daily", "byDay": []string{"MO"}, "startDate": "2026-01-01", "time": "09:00", "timeZone": "UTC"},
		"never":    {"templateId": tpl["id"], "frequency": "monthly", "interval": 12, "byMonthDay": []int{30}, "startDate": "2026-02-01", "time": "09:00", "timeZone": "UTC"},
		"template": {"templateId": project[len(project)-36:], "frequency": "daily", "startDate": "2026-01-01", "time": "09:00", "timeZone": "UTC"},
	} {
		code, body, _ := owner.do("POST", rules, mustJSON(t, bad), map[string]string{"Origin": origin})
		if code != 422 {
			t.Fatalf("%s: got %d %v", name, code, body["code"])
		}
	}
	rule, _ := issueRequest(t, owner, 201, "POST", rules, daily, "", "")
	item := rules + "/" + rule["id"].(string)
	next, err := time.Parse(time.RFC3339, rule["nextOccurrenceAt"].(string))
	if err != nil || !next.After(time.Now()) || next.Hour() != 9 {
		t.Fatalf("next occurrence %v", rule["nextOccurrenceAt"])
	}
	issueRequest(t, member, 200, "GET", item, nil, "", "")
	issueRequest(t, outsider, 404, "GET", item, nil, "", "")
	code, _, _ := owner.do("DELETE", project+"/templates/"+tpl["id"].(string), "", map[string]string{"Origin": origin, "If-Match": `"1"`})
	if code != 409 {
		t.Fatalf("template in use: got %d", code)
	}

	// Nothing is due before the first occurrence.
	f.run(next.Add(-time.Minute))
	if n := len(f.issuesTitled(project, "Standup notes")); n != 0 {
		t.Fatalf("created %d issues early", n)
	}
	// Server "down" for three days: only the latest occurrence gets an issue.
	f.run(next.AddDate(0, 0, 3).Add(time.Minute))
	created := f.issuesTitled(project, "Standup notes")
	if len(created) != 1 || created[0]["dueDate"] != next.AddDate(0, 0, 3).Format(time.DateOnly) {
		t.Fatalf("missed occurrences must be skipped: %v", created)
	}
	rule, _ = issueRequest(t, member, 200, "GET", item, nil, "", "")
	if rule["skippedCount"] != float64(3) || rule["lastOccurrenceDate"] != next.AddDate(0, 0, 3).Format(time.DateOnly) {
		t.Fatalf("rule after run: %v", rule)
	}
	// Retries and concurrent workers create nothing twice.
	f.run(next.AddDate(0, 0, 3).Add(2 * time.Minute))
	var wg sync.WaitGroup
	for range 5 {
		wg.Go(func() { _ = f.svc.RunDueRecurrences(t.Context(), next.AddDate(0, 0, 4).Add(time.Minute)) })
	}
	wg.Wait()
	if n := len(f.issuesTitled(project, "Standup notes")); n != 2 {
		t.Fatalf("expected 2 issues after retries and concurrent runs, got %d", n)
	}

	// Deliberate, bounded catch-up, oldest first, each occurrence once.
	rule, res := issueRequest(t, owner, 200, "GET", item, nil, "", "")
	issueRequest(t, member, 403, "POST", item+"/catch-up", map[string]any{"limit": 2}, res.Header.Get("ETag"), "")
	issueRequest(t, owner, 422, "POST", item+"/catch-up", map[string]any{"limit": 21}, res.Header.Get("ETag"), "")
	rule, res = issueRequest(t, owner, 200, "POST", item+"/catch-up", map[string]any{"limit": 2}, res.Header.Get("ETag"), "")
	if rule["skippedCount"] != float64(1) || len(f.issuesTitled(project, "Standup notes")) != 4 {
		t.Fatalf("catch-up: %v", rule)
	}
	rule, res = issueRequest(t, owner, 200, "POST", item+"/catch-up", map[string]any{"limit": 5}, res.Header.Get("ETag"), "")
	issueRequest(t, owner, 409, "POST", item+"/catch-up", map[string]any{"limit": 5}, res.Header.Get("ETag"), "")
	dates := map[string]bool{}
	for _, issue := range f.issuesTitled(project, "Standup notes") {
		dates[issue["dueDate"].(string)] = true
	}
	if len(dates) != 5 {
		t.Fatalf("one issue per occurrence date expected, got %v", dates)
	}
	occ, _ := issueRequest(t, member, 200, "GET", item+"/occurrences?limit=2", nil, "", "")
	if items := occ["items"].([]any); len(items) != 2 || items[0].(map[string]any)["date"] != next.AddDate(0, 0, 4).Format(time.DateOnly) || occ["nextCursor"] == nil {
		t.Fatalf("occurrences page: %v", occ)
	}

	// Pause and resume; resuming starts after now and makes the caller the owner.
	rule, res = issueRequest(t, owner, 200, "PUT", item+"/state", map[string]any{"state": "paused"}, res.Header.Get("ETag"), "")
	if rule["state"] != "paused" || rule["pauseReason"] != "manual" || rule["nextOccurrenceAt"] != nil {
		t.Fatalf("pause: %v", rule)
	}
	issueRequest(t, owner, 409, "PUT", item+"/state", map[string]any{"state": "paused"}, res.Header.Get("ETag"), "")
	rule, _ = issueRequest(t, manager, 200, "PUT", item+"/state", map[string]any{"state": "active"}, res.Header.Get("ETag"), "")
	if rule["ownerId"] != managerID || rule["state"] != "active" {
		t.Fatalf("resume: %v", rule)
	}

	// The owner loses project access: the rule pauses instead of creating anything.
	before := len(f.issuesTitled(project, "Standup notes"))
	grants, _ := issueRequest(t, owner, 200, "GET", project+"/grants", nil, "", "")
	for _, g := range grants["items"].([]any) {
		if grant := g.(map[string]any); grant["userId"] == managerID {
			workspaceRequest(t, owner, 204, "DELETE", project+"/grants/"+grant["id"].(string), nil, workspacePrecondition(workspaceVersion(t, owner, project)))
		}
	}
	resumed, _ := time.Parse(time.RFC3339, rule["nextOccurrenceAt"].(string))
	f.run(resumed.Add(time.Minute))
	rule, _ = issueRequest(t, owner, 200, "GET", item, nil, "", "")
	if rule["state"] != "paused" || rule["pauseReason"] != "owner_lost_access" || len(f.issuesTitled(project, "Standup notes")) != before {
		t.Fatalf("owner without access: %v", rule)
	}

	// A template that no longer validates pauses the rule too.
	bad, _ := issueRequest(t, owner, 201, "POST", project+"/templates", map[string]any{"name": "Assigned", "type": "task", "title": "Assigned chore", "assigneeIds": []string{memberID}}, "", "")
	badRule, _ := issueRequest(t, owner, 201, "POST", rules, map[string]any{"templateId": bad["id"], "frequency": "weekly", "byDay": []string{"MO", "TH"}, "startDate": "2026-01-01", "time": "07:15", "timeZone": "Europe/Berlin"}, "", "")
	workspaceRequest(t, owner, 204, "DELETE", a+"/teams/"+team+"/members/"+memberID, nil, workspacePrecondition(workspaceVersion(t, owner, a+"/teams/"+team)))
	at, _ := time.Parse(time.RFC3339, badRule["nextOccurrenceAt"].(string))
	f.run(at.Add(time.Minute))
	badRule, _ = issueRequest(t, owner, 200, "GET", rules+"/"+badRule["id"].(string), nil, "", "")
	if badRule["pauseReason"] != "template_invalid" || len(f.issuesTitled(project, "Assigned chore")) != 0 {
		t.Fatalf("invalid template: %v", badRule)
	}
}

// Across the spring-forward gap the 02:30 occurrence moves to 03:30 daylight time, and
// every local day gets exactly one occurrence.
func TestRecurrenceDaylightSaving(t *testing.T) {
	db, owner, a, _, _ := bootMembershipServer(t)
	f := recurrenceFixture{t: t, svc: tenancy.New(db.App), owner: owner, workspace: a}
	team := createTeamFixture(t, owner, a, "home", "Home")
	project := createProjectFixture(t, owner, a, team, "home", "HOME", "Home")
	tpl, _ := issueRequest(t, owner, 201, "POST", project+"/templates", map[string]any{"name": "Night", "type": "task", "title": "Night job", "dueOffsetDays": 0}, "", "")
	rule, _ := issueRequest(t, owner, 201, "POST", project+"/recurrences", map[string]any{"templateId": tpl["id"], "frequency": "daily",
		"startDate": "2027-03-13", "time": "02:30", "timeZone": "America/New_York"}, "", "")
	if rule["nextOccurrenceAt"] != "2027-03-13T07:30:00Z" {
		t.Fatalf("first occurrence %v", rule["nextOccurrenceAt"])
	}
	for _, at := range []string{"2027-03-13T07:31:00Z", "2027-03-14T07:31:00Z", "2027-03-14T07:45:00Z", "2027-03-15T06:31:00Z"} {
		when, _ := time.Parse(time.RFC3339, at)
		f.run(when)
	}
	occ, _ := issueRequest(t, owner, 200, "GET", project+"/recurrences/"+rule["id"].(string)+"/occurrences", nil, "", "")
	want := map[string]string{"2027-03-15": "2027-03-15T06:30:00Z", "2027-03-14": "2027-03-14T07:30:00Z", "2027-03-13": "2027-03-13T07:30:00Z"}
	items := occ["items"].([]any)
	if len(items) != 3 {
		t.Fatalf("occurrences: %v", items)
	}
	for _, it := range items {
		o := it.(map[string]any)
		if o["state"] != "created" || want[o["date"].(string)] != o["occursAt"] {
			t.Fatalf("occurrence %v", o)
		}
	}
	if n := len(f.issuesTitled(project, "Night job")); n != 3 {
		t.Fatalf("expected 3 issues, got %d", n)
	}
}

func mustJSON(t *testing.T, v any) string {
	t.Helper()
	raw, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

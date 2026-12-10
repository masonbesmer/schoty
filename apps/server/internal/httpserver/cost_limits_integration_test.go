//go:build integration

package httpserver_test

import (
	"testing"
	"time"

	"schoty/internal/httpserver"
)

// Cost caps on schedule, dashboard data and reschedule previews (V5-6 review, V56-3).
func TestCostLimits(t *testing.T) {
	d, owner, workspace, _, _ := bootServer(t, httpserver.Deps{})
	team := createTeamFixture(t, owner, workspace, "eng", "Engineering")
	eng := createProjectFixture(t, owner, workspace, team, "eng", "ENG", "Engineering")
	member, memberID := registerWorkspaceMember(t, owner, workspace, "member@example.com", "member")
	putTeamFixture(t, owner, workspace, team, memberID, "member")
	today := time.Now().UTC().Format(time.DateOnly)
	seed, _ := issueRequest(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(eng), "title": "Seed", "startDate": today, "dueDate": today}, "", "seed")
	if _, err := d.Owner.Exec(t.Context(), `INSERT INTO issues (workspace_id, project_id, number, title, type_key, status, priority, description, start_date, due_date)
		SELECT workspace_id, project_id, 1000 + g, 'Bulk', type_key, status, priority, description, start_date, due_date
		FROM issues, generate_series(1, 2100) g WHERE id = $1`, seed["id"]); err != nil {
		t.Fatal(err)
	}

	// Calendar widgets share 5,000 issues: 2,000 + 2,000 + 1,000 + 0, each truncated.
	view, _ := issueRequest(t, owner, 201, "POST", workspace+"/views", fieldObject{"name": "Eng", "scope": "workspace",
		"query": fieldObject{"filter": fieldObject{"kind": "project", "id": leafID(eng)}}}, "", "view-eng")
	var widgets []fieldObject
	for i := range 4 {
		widgets = append(widgets, widget("calendar", 3*i, 0, 3, 2, fieldObject{"viewId": view["id"], "days": 1}))
	}
	dash, _ := issueRequest(t, owner, 201, "POST", workspace+"/dashboards", fieldObject{"name": "Big", "scope": "personal", "widgets": widgets}, "", "")
	data, _ := issueRequest(t, owner, 200, "GET", workspace+"/dashboards/"+dash["id"].(string)+"/data?timeZone=UTC", nil, "", "")
	for i, want := range []int{2000, 2000, 1000, 0} {
		cal := data["widgets"].([]any)[i].(map[string]any)["calendar"].(map[string]any)
		if got := len(cal["issues"].([]any)); got != want || cal["truncated"] != true {
			t.Fatalf("calendar widget %d: %d issues, truncated %v", i, got, cal["truncated"])
		}
	}

	// At most 20 live reschedule plans per caller; the oldest go.
	preview := workspace + "/issues/" + seed["id"].(string) + "/reschedule-preview"
	for range 21 {
		issueRequest(t, owner, 200, "POST", preview, fieldObject{"dueDate": "2099-01-01"}, "", "")
	}
	if n := count(t, d, `SELECT count(*) FROM reschedule_plans`); n != 20 {
		t.Fatalf("live plans: %d", n)
	}

	// 60 requests a minute per caller and operation, then 429 with Retry-After.
	cheap, _ := issueRequest(t, owner, 201, "POST", workspace+"/dashboards", fieldObject{"name": "Small", "scope": "personal",
		"widgets": []fieldObject{widget("my_work", 0, 0, 4, 4, nil)}}, "", "")
	for path, used := range map[string]int{
		workspace + "/schedule?from=2030-01-01&to=2030-01-01":                    0,
		workspace + "/dashboards/" + cheap["id"].(string) + "/data?timeZone=UTC": 1,
		preview: 21,
	} {
		method, body := "GET", any(nil)
		if path == preview {
			method, body = "POST", fieldObject{"dueDate": "2099-01-01"}
		}
		for range 60 - used {
			issueRequest(t, owner, 200, method, path, body, "", "")
		}
		out, res := issueRequest(t, owner, 429, method, path, body, "", "")
		if out["code"] != "rate_limited" || res.Header.Get("Retry-After") != "60" {
			t.Fatalf("%s %s: %v %v", method, path, out, res.Header)
		}
	}
	// Another caller has its own allowance.
	issueRequest(t, member, 200, "GET", workspace+"/schedule?from=2030-01-01&to=2030-01-01", nil, "", "")
}

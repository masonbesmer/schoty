//go:build integration

package httpserver_test

import (
	"fmt"
	"testing"
)

func resultTitles(t *testing.T, c *client, path string) []string {
	t.Helper()
	body, _ := issueRequest(t, c, 200, "GET", path, nil, "", "")
	return titles(body["items"])
}

func TestSavedViewRefinements(t *testing.T) {
	_, owner, a, _, ownerID := bootMembershipServer(t)
	member, memberID := registerWorkspaceMember(t, owner, a, "member@example.test", "member")
	other, _ := registerWorkspaceMember(t, owner, a, "other@example.test", "member")
	team := createTeamFixture(t, owner, a, "eng", "Engineering")
	project := createProjectFixture(t, owner, a, team, "eng", "ENG", "Engineering")
	putTeamFixture(t, owner, a, team, memberID, "member")
	issues := a + "/issues"
	for i, assignees := range [][]string{{memberID}, {ownerID}, {}, {ownerID, memberID}} {
		issueRequest(t, owner, 201, "POST", issues, map[string]any{"projectId": leafID(project), "title": fmt.Sprintf("I%d", i), "assigneeIds": assignees}, "", fmt.Sprintf("i%d", i))
	}
	views := a + "/views"
	mine := map[string]any{"kind": "and", "children": []any{map[string]any{"kind": "project", "id": leafID(project)}, map[string]any{"kind": "assigned-to-me"}}}
	display := map[string]any{"layout": "list", "grouping": "assignee", "columns": []string{"key", "title", "assignees", "due-date"}}
	shared, res := issueRequest(t, owner, 201, "POST", views, map[string]any{"name": "Mine", "scope": "workspace",
		"query": map[string]any{"filter": mine, "sort": map[string]any{"field": "created-at", "direction": "asc"}}, "display": display}, "", "mine")
	if d := shared["display"].(map[string]any); d["layout"] != "list" || d["grouping"] != "assignee" || len(d["columns"].([]any)) != 4 {
		t.Fatalf("display not stored: %v", shared["display"])
	}
	path := views + "/" + shared["id"].(string)
	// assigned-to-me resolves to whoever looks at the shared view.
	if got := fmt.Sprint(resultTitles(t, owner, path+"/results")); got != "[I1 I3]" {
		t.Fatalf("owner sees %s", got)
	}
	if got := fmt.Sprint(resultTitles(t, member, path+"/results")); got != "[I0 I3]" {
		t.Fatalf("member sees %s", got)
	}
	// unassigned and created-at descending.
	unassigned := map[string]any{"filter": map[string]any{"kind": "unassigned"}, "sort": map[string]any{"field": "created-at", "direction": "desc"}}
	body, _ := issueRequest(t, owner, 200, "POST", a+"/issues/query", unassigned, "", "")
	if got := fmt.Sprint(titles(body["items"])); got != "[I2]" {
		t.Fatalf("unassigned: %s", got)
	}
	page, _ := issueRequest(t, owner, 200, "POST", a+"/issues/query?limit=2", map[string]any{"sort": map[string]any{"field": "created-at", "direction": "desc"}}, "", "")
	next, _ := issueRequest(t, owner, 200, "POST", a+"/issues/query?limit=2&cursor="+page["nextCursor"].(string), map[string]any{"sort": map[string]any{"field": "created-at", "direction": "desc"}}, "", "")
	if got := fmt.Sprint(append(titles(page["items"]), titles(next["items"])...)); got != "[I3 I2 I1 I0]" {
		t.Fatalf("created-at paging: %s", got)
	}
	// Invalid display and filters are rejected.
	for name, bad := range map[string]map[string]any{
		"layout":   {"layout": "gantt", "grouping": "none", "columns": []string{}},
		"grouping": {"layout": "list", "grouping": "type", "columns": []string{}},
		"column":   {"layout": "list", "grouping": "none", "columns": []string{"secret"}},
		"repeat":   {"layout": "list", "grouping": "none", "columns": []string{"key", "key"}},
	} {
		code, problem, _ := owner.do("POST", views, mustJSON(t, map[string]any{"name": name, "scope": "personal", "query": map[string]any{}, "display": bad}),
			map[string]string{"Origin": origin, "Idempotency-Key": "bad-" + name})
		if code != 422 && code != 400 {
			t.Fatalf("%s accepted: %d %v", name, code, problem["code"])
		}
	}
	issueRequest(t, owner, 422, "POST", a+"/issues/query", map[string]any{"filter": map[string]any{"kind": "assigned-to-me", "id": memberID}}, "", "")
	// Updating keeps or changes the display.
	display["grouping"] = "label"
	updated, _ := issueRequest(t, owner, 200, "PUT", path, map[string]any{"name": "Mine", "scope": "workspace", "query": map[string]any{"filter": mine}, "display": display}, res.Header.Get("ETag"), "")
	if updated["display"].(map[string]any)["grouping"] != "label" {
		t.Fatalf("display update: %v", updated["display"])
	}
	// An update without display keeps the stored one.
	renamed, _ := issueRequest(t, owner, 200, "PUT", path, map[string]any{"name": "Mine renamed", "scope": "workspace", "query": map[string]any{"filter": mine}},
		fmt.Sprintf(`"%v"`, updated["version"]), "")
	if renamed["display"].(map[string]any)["grouping"] != "label" {
		t.Fatalf("display lost on update: %v", renamed["display"])
	}

	// Duplicate: a shared view becomes the caller's personal view; another person's personal view is invisible.
	copy, _ := issueRequest(t, member, 201, "POST", path+"/duplicate", nil, "", "dup-1")
	if copy["scope"] != "personal" || copy["ownerId"] != memberID || copy["canEdit"] != true || copy["name"] != "Mine renamed (copy)" ||
		copy["display"].(map[string]any)["layout"] != "list" {
		t.Fatalf("duplicate: %v", copy)
	}
	again, _ := issueRequest(t, member, 201, "POST", path+"/duplicate", nil, "", "dup-1")
	if again["id"] != copy["id"] {
		t.Fatal("duplicate must be idempotent")
	}
	issueRequest(t, other, 404, "POST", views+"/"+copy["id"].(string)+"/duplicate", nil, "", "dup-2")
	issueRequest(t, member, 400, "POST", path+"/duplicate", nil, "", "")
}

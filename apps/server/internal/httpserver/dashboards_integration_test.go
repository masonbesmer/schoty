//go:build integration

package httpserver_test

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func widget(kind string, x, y, w, h int, extra fieldObject) fieldObject {
	out := fieldObject{"kind": kind, "x": x, "y": y, "w": w, "h": h}
	for k, v := range extra {
		out[k] = v
	}
	return out
}

func groupCounts(t *testing.T, data map[string]any) (map[string]float64, float64) {
	t.Helper()
	out, sum := map[string]float64{}, 0.0
	for _, g := range data["count"].(map[string]any)["groups"].([]any) {
		row := g.(map[string]any)
		out[row["key"].(string)] = row["count"].(float64)
		sum += row["count"].(float64)
	}
	return out, sum
}

func TestDashboards(t *testing.T) {
	d, owner, a, b, _ := bootMembershipServer(t)
	admin, _ := registerOrgMember(t, owner, a, "admin@example.test", "admin")
	manager, managerID := registerOrgMember(t, owner, a, "manager@example.test", "member")
	member, memberID := registerOrgMember(t, owner, a, "member@example.test", "member")
	outsider, _ := registerOrgMember(t, owner, b, "outsider@example.test", "member")
	team := createTeamFixture(t, owner, a, "eng", "Engineering")
	secretTeam := createTeamFixture(t, owner, a, "secret", "Secret")
	eng := createProjectFixture(t, owner, a, team, "eng", "ENG", "Engineering")
	hidden := createProjectFixture(t, owner, a, secretTeam, "secret", "SEC", "Secret")
	grantFixture(t, owner, eng, "userId", managerID, "manager")
	grantFixture(t, owner, eng, "userId", memberID, "contributor")

	today := time.Now().UTC()
	day := func(n int) string { return today.AddDate(0, 0, n).Format(time.DateOnly) }
	create := func(project, title string, body fieldObject) {
		body["projectId"], body["title"] = leafID(project), title
		issueRequest(t, owner, 201, "POST", a+"/issues", body, "", "create-"+strings.ReplaceAll(title, " ", "-"))
	}
	create(eng, "Soon", fieldObject{"priority": "high", "assigneeIds": []string{memberID}, "dueDate": day(2)})
	create(eng, "Later", fieldObject{"priority": "low", "dueDate": day(40)})
	create(eng, "Shared", fieldObject{"priority": "high", "assigneeIds": []string{memberID, managerID}})
	create(hidden, "Hidden secret issue", fieldObject{"dueDate": day(1)})

	view := func(actor *client, name, scope string, scopeID string, filter fieldObject) string {
		body := fieldObject{"name": name, "scope": scope, "query": fieldObject{"filter": filter}}
		if scopeID != "" {
			body["scopeId"] = scopeID
		}
		row, _ := issueRequest(t, actor, 201, "POST", a+"/views", body, "", "view-"+strings.ReplaceAll(name, " ", "-"))
		return row["id"].(string)
	}
	engView := view(owner, "Engineering", "organization", "", fieldObject{"kind": "project", "id": leafID(eng)})
	hiddenView := view(owner, "Confidential roadmap", "project", leafID(hidden), fieldObject{"kind": "project", "id": leafID(hidden)})
	redactedView := view(owner, "Redacted", "organization", "", fieldObject{"kind": "project", "id": leafID(hidden)})
	ownerPrivate := view(owner, "Owner private", "personal", "", nil)
	ownerPrivate2 := view(owner, "Owner private 2", "personal", "", nil)
	dashboards := a + "/dashboards"

	// Personal dashboard: private to its owner.
	widgets := []fieldObject{
		widget("my_work", 0, 0, 4, 4, nil),
		widget("view_list", 4, 0, 4, 4, fieldObject{"viewId": engView, "limit": 2}),
		widget("view_count", 8, 0, 4, 2, fieldObject{"viewId": engView}),
		widget("view_count", 8, 2, 4, 2, fieldObject{"viewId": engView, "groupBy": "priority"}),
		widget("view_count", 0, 4, 4, 2, fieldObject{"viewId": engView, "groupBy": "assignee"}),
		widget("view_count", 4, 4, 4, 2, fieldObject{"viewId": engView, "groupBy": "status_category"}),
		widget("calendar", 8, 4, 4, 4, fieldObject{"viewId": engView, "days": 7}),
		widget("view_count", 0, 6, 4, 2, fieldObject{"viewId": redactedView}),
	}
	mine, res := issueRequest(t, member, 201, "POST", dashboards, fieldObject{"name": " Mine ", "scope": "personal", "widgets": widgets}, "", "")
	path := dashboards + "/" + mine["id"].(string)
	if mine["name"] != "Mine" || mine["canEdit"] != true || mine["ownerId"] != memberID || len(mine["widgets"].([]any)) != 8 || res.Header.Get("ETag") != `"1"` {
		t.Fatalf("created dashboard: %v", mine)
	}
	issueRequest(t, member, 200, "GET", path, nil, "", "")
	for _, other := range []*client{manager, admin, owner} {
		issueRequest(t, other, 404, "GET", path, nil, "", "")
		issueRequest(t, other, 404, "GET", path+"/data?timeZone=UTC", nil, "", "")
		issueRequest(t, other, 404, "PUT", path, fieldObject{"name": "x", "scope": "personal", "widgets": []any{}}, `"1"`, "")
	}
	if list, _ := issueRequest(t, manager, 200, "GET", dashboards, nil, "", ""); len(list["items"].([]any)) != 0 {
		t.Fatalf("another person's personal dashboard listed: %v", list)
	}
	if list, _ := issueRequest(t, member, 200, "GET", dashboards, nil, "", ""); len(list["items"].([]any)) != 1 {
		t.Fatalf("own dashboard not listed: %v", list)
	}

	// Widget data with the caller's authorization; counts match the list.
	data, _ := issueRequest(t, member, 200, "GET", path+"/data?timeZone=UTC", nil, "", "")
	if data["today"] != day(0) || data["version"] != 1.0 || data["dashboardId"] != mine["id"] {
		t.Fatalf("data header: %v", data)
	}
	w := func(i int) map[string]any { return data["widgets"].([]any)[i].(map[string]any) }
	work := w(0)["myWork"].(map[string]any)
	if w(0)["status"] != "ok" || len(work["upcoming"].([]any)) != 1 || len(work["later"].([]any)) != 1 {
		t.Fatalf("my work: %v", w(0))
	}
	list := w(1)["list"].(map[string]any)
	if w(1)["status"] != "ok" || len(list["items"].([]any)) != 2 || list["total"] != 3.0 || list["truncated"] != true || list["filterRedacted"] != false {
		t.Fatalf("list widget: %v", w(1))
	}
	if count := w(2)["count"].(map[string]any); count["total"] != list["total"] || count["groups"] != nil {
		t.Fatalf("count does not match list: %v", w(2))
	}
	if groups, sum := groupCounts(t, w(3)); sum != 3 || groups["high"] != 2 || groups["low"] != 1 {
		t.Fatalf("priority groups: %v", groups)
	}
	if groups, _ := groupCounts(t, w(4)); groups[memberID] != 2 || groups[managerID] != 1 || groups["none"] != 1 || len(groups) != 3 {
		t.Fatalf("assignee groups: %v", groups)
	}
	if _, sum := groupCounts(t, w(5)); sum != 3 {
		t.Fatalf("status category groups: %v", w(5))
	}
	calendar := w(6)["calendar"].(map[string]any)
	if issues := calendar["issues"].([]any); calendar["from"] != day(0) || calendar["to"] != day(6) || len(issues) != 1 || issues[0].(map[string]any)["title"] != "Soon" {
		t.Fatalf("calendar widget: %v", calendar)
	}
	if count := w(7)["count"].(map[string]any); count["total"] != 0.0 || count["filterRedacted"] != true {
		t.Fatalf("redacted count: %v", w(7))
	}
	issueRequest(t, member, 422, "GET", path+"/data?timeZone=Mars/Base", nil, "", "")

	// Hidden view: never readable by the member, per-widget forbidden, never data or name.
	issueRequest(t, member, 422, "POST", dashboards, fieldObject{"name": "Peek", "scope": "personal",
		"widgets": []fieldObject{widget("view_list", 0, 0, 4, 4, fieldObject{"viewId": hiddenView, "limit": 5})}}, "", "")
	issueRequest(t, member, 403, "POST", dashboards, fieldObject{"name": "Org", "scope": "org", "widgets": []any{}}, "", "")
	shared, _ := issueRequest(t, owner, 201, "POST", dashboards, fieldObject{"name": "Company", "scope": "org", "widgets": []fieldObject{
		widget("view_list", 0, 0, 6, 4, fieldObject{"viewId": hiddenView, "limit": 10}),
		widget("view_count", 6, 0, 6, 4, fieldObject{"viewId": engView}),
		widget("calendar", 0, 4, 6, 4, fieldObject{"viewId": hiddenView, "days": 7}),
	}}, "", "")
	sharedPath := dashboards + "/" + shared["id"].(string)
	data, _ = issueRequest(t, member, 200, "GET", sharedPath+"/data?timeZone=UTC", nil, "", "")
	raw, _ := json.Marshal(data)
	for _, i := range []int{0, 2} {
		got := w(i)
		if got["status"] != "forbidden" || len(got) != 2 {
			t.Fatalf("hidden view widget %d: %v", i, got)
		}
	}
	if w(1)["status"] != "ok" || w(1)["count"].(map[string]any)["total"] != 3.0 {
		t.Fatalf("readable widget beside a forbidden one: %v", w(1))
	}
	if strings.Contains(string(raw), "Hidden secret issue") || strings.Contains(string(raw), "Confidential roadmap") || strings.Contains(string(raw), leafID(hidden)) {
		t.Fatalf("forbidden widget leaked: %s", raw)
	}
	data, _ = issueRequest(t, owner, 200, "GET", sharedPath+"/data?timeZone=UTC", nil, "", "")
	if w(0)["status"] != "ok" || w(0)["list"].(map[string]any)["items"].([]any)[0].(map[string]any)["title"] != "Hidden secret issue" {
		t.Fatalf("owner widget data: %v", w(0))
	}

	// Org scope: members read, only admins edit.
	got, res := issueRequest(t, member, 200, "GET", sharedPath, nil, "", "")
	if got["canEdit"] != false {
		t.Fatalf("member can edit an org dashboard: %v", got)
	}
	issueRequest(t, member, 403, "PUT", sharedPath, fieldObject{"name": "Mine now", "scope": "org", "widgets": []any{}}, res.Header.Get("ETag"), "")
	issueRequest(t, member, 403, "DELETE", sharedPath, nil, res.Header.Get("ETag"), "")
	orgDash, _ := issueRequest(t, admin, 201, "POST", dashboards, fieldObject{"name": "Admins", "scope": "org", "widgets": []any{}}, "", "")
	issueRequest(t, owner, 201, "POST", dashboards, fieldObject{"name": "Elsewhere", "scope": "personal", "widgets": []any{}}, "", "")

	// Project scope: readers read, only project managers edit.
	issueRequest(t, member, 403, "POST", dashboards, fieldObject{"name": "P", "scope": "project", "scopeId": leafID(eng), "widgets": []any{}}, "", "")
	issueRequest(t, member, 404, "POST", dashboards, fieldObject{"name": "P", "scope": "project", "scopeId": leafID(hidden), "widgets": []any{}}, "", "")
	project, _ := issueRequest(t, manager, 201, "POST", dashboards, fieldObject{"name": "Eng board", "scope": "project", "scopeId": leafID(eng), "widgets": []any{}}, "", "")
	projectPath := dashboards + "/" + project["id"].(string)
	if got, _ := issueRequest(t, member, 200, "GET", projectPath, nil, "", ""); got["canEdit"] != false || got["scopeId"] != leafID(eng) {
		t.Fatalf("project dashboard for a contributor: %v", got)
	}
	issueRequest(t, member, 403, "PUT", projectPath, fieldObject{"name": "x", "scope": "project", "scopeId": leafID(eng), "widgets": []any{}}, `"1"`, "")
	// A manager may keep a widget whose view only someone else can read, but not add one.
	ownerWidget := widget("view_list", 0, 0, 4, 4, fieldObject{"viewId": ownerPrivate, "limit": 5})
	_, res = issueRequest(t, owner, 200, "PUT", projectPath, fieldObject{"name": "Eng board", "scope": "project", "scopeId": leafID(eng),
		"widgets": []fieldObject{ownerWidget}}, `"1"`, "")
	updated, res := issueRequest(t, manager, 200, "PUT", projectPath, fieldObject{"name": "Renamed", "scope": "project", "scopeId": leafID(eng),
		"widgets": []fieldObject{ownerWidget, widget("my_work", 4, 0, 4, 4, nil)}}, res.Header.Get("ETag"), "")
	if updated["name"] != "Renamed" || updated["version"] != 3.0 || res.Header.Get("ETag") != `"3"` {
		t.Fatalf("manager update: %v", updated)
	}
	issueRequest(t, manager, 422, "PUT", projectPath, fieldObject{"name": "Renamed", "scope": "project", "scopeId": leafID(eng),
		"widgets": []fieldObject{ownerWidget, widget("view_count", 4, 0, 4, 4, fieldObject{"viewId": ownerPrivate2})}}, `"3"`, "")
	// Moving to org scope needs organization administration.
	issueRequest(t, manager, 403, "PUT", projectPath, fieldObject{"name": "Renamed", "scope": "org", "widgets": []any{}}, `"3"`, "")

	// Versions: stale If-Match is refused (412 per docs/04), missing is 428.
	issueRequest(t, manager, 412, "PUT", projectPath, fieldObject{"name": "Stale", "scope": "project", "scopeId": leafID(eng), "widgets": []any{}}, `"2"`, "")
	issueRequest(t, manager, 428, "PUT", projectPath, fieldObject{"name": "No tag", "scope": "project", "scopeId": leafID(eng), "widgets": []any{}}, "", "")
	issueRequest(t, manager, 412, "DELETE", projectPath, nil, `"2"`, "")

	// Limits and validation.
	var full []fieldObject
	for i := range 24 {
		full = append(full, widget("my_work", i%12, i/12, 1, 1, nil))
	}
	issueRequest(t, member, 201, "POST", dashboards, fieldObject{"name": "Full", "scope": "personal", "widgets": full}, "", "")
	issueRequest(t, member, 201, "POST", dashboards, fieldObject{"name": "Edges", "scope": "personal", "widgets": []fieldObject{
		widget("view_list", 0, 0, 6, 2, fieldObject{"viewId": engView, "limit": 50}),
		widget("calendar", 6, 0, 6, 2, fieldObject{"viewId": engView, "days": 60}),
	}}, "", "")
	for name, bad := range map[string]fieldObject{
		"25 widgets":       {"name": "Too many", "scope": "personal", "widgets": append(full, widget("my_work", 0, 2, 1, 1, nil))},
		"limit 51":         {"name": "L", "scope": "personal", "widgets": []fieldObject{widget("view_list", 0, 0, 4, 4, fieldObject{"viewId": engView, "limit": 51})}},
		"no limit":         {"name": "L", "scope": "personal", "widgets": []fieldObject{widget("view_list", 0, 0, 4, 4, fieldObject{"viewId": engView})}},
		"61 days":          {"name": "L", "scope": "personal", "widgets": []fieldObject{widget("calendar", 0, 0, 4, 4, fieldObject{"viewId": engView, "days": 61})}},
		"bad group":        {"name": "L", "scope": "personal", "widgets": []fieldObject{widget("view_count", 0, 0, 4, 4, fieldObject{"viewId": engView, "groupBy": "label"})}},
		"past column 12":   {"name": "L", "scope": "personal", "widgets": []fieldObject{widget("my_work", 10, 0, 4, 4, nil)}},
		"overlap":          {"name": "L", "scope": "personal", "widgets": []fieldObject{widget("my_work", 0, 0, 4, 4, nil), widget("my_work", 3, 3, 4, 4, nil)}},
		"my work view":     {"name": "L", "scope": "personal", "widgets": []fieldObject{widget("my_work", 0, 0, 4, 4, fieldObject{"viewId": engView})}},
		"unknown view":     {"name": "L", "scope": "personal", "widgets": []fieldObject{widget("view_count", 0, 0, 4, 4, fieldObject{"viewId": leafID(eng)})}},
		"unknown kind":     {"name": "L", "scope": "personal", "widgets": []fieldObject{widget("chart", 0, 0, 4, 4, fieldObject{"viewId": engView})}},
		"blank name":       {"name": "  ", "scope": "personal", "widgets": []any{}},
		"project no id":    {"name": "L", "scope": "project", "widgets": []any{}},
		"personal with id": {"name": "L", "scope": "personal", "scopeId": leafID(eng), "widgets": []any{}},
		"organization":     {"name": "L", "scope": "organization", "widgets": []any{}},
	} {
		if p, _ := issueRequest(t, owner, 422, "POST", dashboards, bad, "", ""); p["code"] != "invalid_dashboard" {
			t.Fatalf("%s: %v", name, p)
		}
	}

	// Another organization: not found.
	issueRequest(t, outsider, 404, "GET", path, nil, "", "")
	issueRequest(t, outsider, 404, "GET", sharedPath+"/data?timeZone=UTC", nil, "", "")
	issueRequest(t, outsider, 404, "GET", dashboards, nil, "", "")
	issueRequest(t, owner, 404, "GET", b+"/dashboards/"+shared["id"].(string), nil, "", "")
	issueRequest(t, owner, 404, "GET", b+"/dashboards/"+shared["id"].(string)+"/data?timeZone=UTC", nil, "", "")
	issueRequest(t, owner, 422, "POST", b+"/dashboards", fieldObject{"name": "Cross", "scope": "personal",
		"widgets": []fieldObject{widget("view_count", 0, 0, 4, 4, fieldObject{"viewId": engView})}}, "", "")

	// A deleted view turns its widgets forbidden; deleting a dashboard hides it.
	_, res = issueRequest(t, owner, 200, "GET", a+"/views/"+engView, nil, "", "")
	issueRequest(t, owner, 204, "DELETE", a+"/views/"+engView, nil, res.Header.Get("ETag"), "")
	data, _ = issueRequest(t, member, 200, "GET", path+"/data?timeZone=UTC", nil, "", "")
	if w(0)["status"] != "ok" || w(1)["status"] != "forbidden" || w(6)["status"] != "forbidden" {
		t.Fatalf("deleted view widgets: %v", data)
	}
	_, res = issueRequest(t, admin, 200, "GET", dashboards+"/"+orgDash["id"].(string), nil, "", "")
	issueRequest(t, admin, 204, "DELETE", dashboards+"/"+orgDash["id"].(string), nil, res.Header.Get("ETag"), "")
	issueRequest(t, admin, 404, "GET", dashboards+"/"+orgDash["id"].(string), nil, "", "")
	issueRequest(t, admin, 404, "DELETE", dashboards+"/"+orgDash["id"].(string), nil, `"2"`, "")

	// Every change is audited and has an outbox event.
	var audits, events int
	if err := d.Owner.QueryRow(t.Context(), `SELECT count(*) FROM audit_events WHERE action LIKE 'dashboard.%' AND target_type = 'dashboard'`).Scan(&audits); err != nil {
		t.Fatal(err)
	}
	if err := d.Owner.QueryRow(t.Context(), `SELECT count(*) FROM outbox_events WHERE type LIKE 'dashboard.%' AND resource_type = 'dashboard'`).Scan(&events); err != nil {
		t.Fatal(err)
	}
	// Created: mine, shared, admins, elsewhere, project, full, edges (7); updated twice; deleted once.
	if audits != 10 || events != 10 {
		t.Fatalf("audit %d, events %d, want 10 each", audits, events)
	}
}

func TestBoardBackground(t *testing.T) {
	_, owner, a, _, _ := bootMembershipServer(t)
	display := fieldObject{"layout": "board", "grouping": "none", "columns": []string{}, "background": "lagoon"}
	view, res := issueRequest(t, owner, 201, "POST", a+"/views", fieldObject{"name": "Bg", "scope": "personal", "query": fieldObject{}, "display": display}, "", "bg")
	if view["display"].(map[string]any)["background"] != "lagoon" {
		t.Fatalf("background not stored: %v", view)
	}
	path := a + "/views/" + view["id"].(string)
	display["background"] = "neon"
	if p, _ := issueRequest(t, owner, 422, "PUT", path, fieldObject{"name": "Bg", "scope": "personal", "query": fieldObject{}, "display": display}, res.Header.Get("ETag"), ""); p["code"] != "invalid_saved_view" {
		t.Fatalf("invalid background: %v", p)
	}
	if p, _ := issueRequest(t, owner, 422, "POST", a+"/views", fieldObject{"name": "Bad", "scope": "personal", "query": fieldObject{}, "display": display}, "", "bad-bg"); p["code"] != "invalid_saved_view" {
		t.Fatalf("invalid background on create: %v", p)
	}
	delete(display, "background")
	updated, _ := issueRequest(t, owner, 200, "PUT", path, fieldObject{"name": "Bg", "scope": "personal", "query": fieldObject{}, "display": display}, res.Header.Get("ETag"), "")
	if _, ok := updated["display"].(map[string]any)["background"]; ok {
		t.Fatalf("background not cleared: %v", updated)
	}
}

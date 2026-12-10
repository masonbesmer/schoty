//go:build integration

package httpserver_test

import (
	"encoding/json"
	"maps"
	"net/url"
	"slices"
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
	admin, _ := registerWorkspaceMember(t, owner, a, "admin@example.test", "admin")
	manager, managerID := registerWorkspaceMember(t, owner, a, "manager@example.test", "member")
	member, memberID := registerWorkspaceMember(t, owner, a, "member@example.test", "member")
	outsider, _ := registerWorkspaceMember(t, owner, b, "outsider@example.test", "member")
	stranger, _ := registerWorkspaceMember(t, owner, a, "stranger@example.test", "member") // no grant on any project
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
	engView := view(owner, "Engineering", "workspace", "", fieldObject{"kind": "project", "id": leafID(eng)})
	hiddenView := view(owner, "Confidential roadmap", "project", leafID(hidden), fieldObject{"kind": "project", "id": leafID(hidden)})
	redactedView := view(owner, "Redacted", "workspace", "", fieldObject{"kind": "project", "id": leafID(hidden)})
	allView := view(owner, "Everything", "workspace", "", nil)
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
		widget("view_list", 4, 6, 4, 2, fieldObject{"viewId": engView, "limit": 3}),
		widget("view_list", 0, 8, 4, 2, fieldObject{"viewId": redactedView, "limit": 5}),
		widget("calendar", 4, 8, 4, 2, fieldObject{"viewId": redactedView, "days": 7}),
		widget("view_count", 8, 8, 4, 2, fieldObject{"viewId": allView, "groupBy": "priority"}),
	}
	mine, res := issueRequest(t, member, 201, "POST", dashboards, fieldObject{"name": " Mine ", "scope": "personal", "widgets": widgets}, "", "")
	path := dashboards + "/" + mine["id"].(string)
	if mine["name"] != "Mine" || mine["canEdit"] != true || mine["ownerId"] != memberID || len(mine["widgets"].([]any)) != 12 || res.Header.Get("ETag") != `"1"` {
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
	if groups, _ := groupCounts(t, w(5)); len(groups) != 1 || groups["backlog"] != 3 {
		t.Fatalf("status category groups: %v", groups)
	}
	calendar := w(6)["calendar"].(map[string]any)
	if issues := calendar["issues"].([]any); calendar["from"] != day(0) || calendar["to"] != day(6) || len(issues) != 1 || issues[0].(map[string]any)["title"] != "Soon" {
		t.Fatalf("calendar widget: %v", calendar)
	}
	if count := w(7)["count"].(map[string]any); count["total"] != 0.0 || count["filterRedacted"] != true {
		t.Fatalf("redacted count: %v", w(7))
	}
	if list := w(8)["list"].(map[string]any); len(list["items"].([]any)) != 3 || list["total"] != 3.0 || list["truncated"] != false {
		t.Fatalf("list with limit = total: %v", w(8))
	}
	if list := w(9)["list"].(map[string]any); len(list["items"].([]any)) != 0 || list["filterRedacted"] != true {
		t.Fatalf("redacted list: %v", w(9))
	}
	if cal := w(10)["calendar"].(map[string]any); len(cal["issues"].([]any)) != 0 || cal["filterRedacted"] != true {
		t.Fatalf("redacted calendar: %v", w(10))
	}
	// An unfiltered view counts only readable projects: 3 for the member, 4 for the owner.
	if groups, sum := groupCounts(t, w(11)); w(11)["count"].(map[string]any)["total"] != 3.0 || sum != 3 || groups["none"] != 0 {
		t.Fatalf("unfiltered count for the member: %v", w(11))
	}
	issueRequest(t, member, 422, "GET", path+"/data?timeZone=Mars/Base", nil, "", "")

	// Hidden view: never readable by the member, per-widget forbidden, never data or name.
	issueRequest(t, member, 422, "POST", dashboards, fieldObject{"name": "Peek", "scope": "personal",
		"widgets": []fieldObject{widget("view_list", 0, 0, 4, 4, fieldObject{"viewId": hiddenView, "limit": 5})}}, "", "")
	issueRequest(t, member, 403, "POST", dashboards, fieldObject{"name": "Workspace", "scope": "workspace", "widgets": []any{}}, "", "")
	shared, _ := issueRequest(t, owner, 201, "POST", dashboards, fieldObject{"name": "Company", "scope": "workspace", "widgets": []fieldObject{
		widget("view_list", 0, 0, 6, 4, fieldObject{"viewId": hiddenView, "limit": 10}),
		widget("view_count", 6, 0, 6, 4, fieldObject{"viewId": engView}),
		widget("calendar", 0, 4, 6, 4, fieldObject{"viewId": hiddenView, "days": 7}),
		widget("view_count", 6, 4, 6, 4, fieldObject{"viewId": allView, "groupBy": "priority"}),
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
	if groups, sum := groupCounts(t, w(3)); w(3)["count"].(map[string]any)["total"] != 4.0 || sum != 4 || groups["none"] != 1 {
		t.Fatalf("unfiltered count for the owner: %v", w(3))
	}
	data, _ = issueRequest(t, member, 200, "GET", sharedPath+"/data?timeZone=UTC", nil, "", "")
	if groups, sum := groupCounts(t, w(3)); w(3)["count"].(map[string]any)["total"] != 3.0 || sum != 3 || groups["none"] != 0 {
		t.Fatalf("unfiltered count for the member: %v", w(3))
	}

	// Workspace scope: members read, only admins edit.
	got, res := issueRequest(t, member, 200, "GET", sharedPath, nil, "", "")
	if got["canEdit"] != false {
		t.Fatalf("member can edit a workspace dashboard: %v", got)
	}
	// Without edit rights, ids of views the caller cannot read are not shown.
	if ws := got["widgets"].([]any); ws[0].(map[string]any)["viewId"] != nil || ws[2].(map[string]any)["viewId"] != nil || ws[1].(map[string]any)["viewId"] != engView {
		t.Fatalf("view ids for a member: %v", ws)
	}
	if got, _ := issueRequest(t, admin, 200, "GET", sharedPath, nil, "", ""); got["widgets"].([]any)[0].(map[string]any)["viewId"] != hiddenView {
		t.Fatalf("view ids for an editor: %v", got)
	}
	issueRequest(t, member, 403, "PUT", sharedPath, fieldObject{"name": "Mine now", "scope": "workspace", "widgets": []any{}}, res.Header.Get("ETag"), "")
	issueRequest(t, member, 403, "DELETE", sharedPath, nil, res.Header.Get("ETag"), "")
	workspaceDash, _ := issueRequest(t, admin, 201, "POST", dashboards, fieldObject{"name": "Admins", "scope": "workspace", "widgets": []any{}}, "", "")
	elsewhere, _ := issueRequest(t, owner, 201, "POST", dashboards, fieldObject{"name": "Elsewhere", "scope": "personal", "widgets": []any{}}, "", "")
	// A workspace admin edits a workspace dashboard someone else created.
	_, res = issueRequest(t, owner, 200, "GET", sharedPath, nil, "", "")
	if got, _ := issueRequest(t, admin, 200, "PUT", sharedPath, fieldObject{"name": "Company wide", "scope": "workspace",
		"widgets": shared["widgets"]}, res.Header.Get("ETag"), ""); got["name"] != "Company wide" || got["ownerId"] != shared["ownerId"] {
		t.Fatalf("admin update: %v", got)
	}

	// Project scope: readers read, only project managers edit.
	issueRequest(t, member, 403, "POST", dashboards, fieldObject{"name": "P", "scope": "project", "scopeId": leafID(eng), "widgets": []any{}}, "", "")
	issueRequest(t, member, 404, "POST", dashboards, fieldObject{"name": "P", "scope": "project", "scopeId": leafID(hidden), "widgets": []any{}}, "", "")
	project, _ := issueRequest(t, manager, 201, "POST", dashboards, fieldObject{"name": "Eng board", "scope": "project", "scopeId": leafID(eng), "widgets": []any{}}, "", "")
	projectPath := dashboards + "/" + project["id"].(string)
	if got, _ := issueRequest(t, member, 200, "GET", projectPath, nil, "", ""); got["canEdit"] != false || got["scopeId"] != leafID(eng) {
		t.Fatalf("project dashboard for a contributor: %v", got)
	}
	issueRequest(t, member, 403, "PUT", projectPath, fieldObject{"name": "x", "scope": "project", "scopeId": leafID(eng), "widgets": []any{}}, `"1"`, "")
	issueRequest(t, member, 403, "DELETE", projectPath, nil, `"1"`, "")
	// A member without access to the project does not see its dashboard at all.
	issueRequest(t, stranger, 404, "GET", projectPath, nil, "", "")
	issueRequest(t, stranger, 404, "GET", projectPath+"/data?timeZone=UTC", nil, "", "")
	issueRequest(t, stranger, 404, "PUT", projectPath, fieldObject{"name": "x", "scope": "project", "scopeId": leafID(eng), "widgets": []any{}}, `"1"`, "")
	issueRequest(t, stranger, 404, "DELETE", projectPath, nil, `"1"`, "")
	if list, _ := issueRequest(t, stranger, 200, "GET", dashboards, nil, "", ""); len(list["items"].([]any)) != 2 {
		t.Fatalf("stranger sees only the two workspace dashboards: %v", list)
	}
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
	// Moving to workspace scope needs workspace administration.
	issueRequest(t, manager, 403, "PUT", projectPath, fieldObject{"name": "Renamed", "scope": "workspace", "widgets": []any{}}, `"3"`, "")

	// Versions: stale If-Match is refused (412 per docs/04), missing is 428.
	issueRequest(t, manager, 412, "PUT", projectPath, fieldObject{"name": "Stale", "scope": "project", "scopeId": leafID(eng), "widgets": []any{}}, `"2"`, "")
	issueRequest(t, manager, 428, "PUT", projectPath, fieldObject{"name": "No tag", "scope": "project", "scopeId": leafID(eng), "widgets": []any{}}, "", "")
	issueRequest(t, manager, 412, "DELETE", projectPath, nil, `"2"`, "")
	issueRequest(t, manager, 428, "DELETE", projectPath, nil, "", "")
	if got, res := issueRequest(t, member, 200, "GET", projectPath, nil, "", ""); got["name"] != "Renamed" || res.Header.Get("ETag") != `"3"` {
		t.Fatalf("refused changes altered the dashboard: %v", got)
	}

	// Limits and validation.
	var full []fieldObject
	for i := range 24 {
		full = append(full, widget("my_work", i%12, i/12, 1, 1, nil))
	}
	fullDash, _ := issueRequest(t, member, 201, "POST", dashboards, fieldObject{"name": "Full", "scope": "personal", "widgets": full}, "", "")
	edges, _ := issueRequest(t, member, 201, "POST", dashboards, fieldObject{"name": "Edges", "scope": "personal", "widgets": []fieldObject{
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
		"short scope":      {"name": "L", "scope": "org", "widgets": []any{}},
	} {
		if p, _ := issueRequest(t, owner, 422, "POST", dashboards, bad, "", ""); p["code"] != "invalid_dashboard" {
			t.Fatalf("%s: %v", name, p)
		}
	}

	// Another workspace: not found.
	issueRequest(t, outsider, 404, "GET", path, nil, "", "")
	issueRequest(t, outsider, 404, "GET", sharedPath+"/data?timeZone=UTC", nil, "", "")
	issueRequest(t, outsider, 404, "GET", dashboards, nil, "", "")
	issueRequest(t, owner, 404, "GET", b+"/dashboards/"+shared["id"].(string), nil, "", "")
	issueRequest(t, owner, 404, "GET", b+"/dashboards/"+shared["id"].(string)+"/data?timeZone=UTC", nil, "", "")
	issueRequest(t, owner, 422, "POST", b+"/dashboards", fieldObject{"name": "Cross", "scope": "personal",
		"widgets": []fieldObject{widget("view_count", 0, 0, 4, 4, fieldObject{"viewId": engView})}}, "", "")

	// Paging one at a time returns each readable dashboard once and nobody else's personal one.
	id := func(row map[string]any) string { return row["id"].(string) }
	page := func(actor *client) []string {
		var ids []string
		query := "?limit=1"
		for range 20 {
			body, _ := issueRequest(t, actor, 200, "GET", dashboards+query, nil, "", "")
			for _, row := range body["items"].([]any) {
				ids = append(ids, id(row.(map[string]any)))
			}
			cursor, ok := body["nextCursor"].(string)
			if !ok {
				slices.Sort(ids)
				return ids
			}
			query = "?limit=1&cursor=" + url.QueryEscape(cursor)
		}
		t.Fatal("paging did not end")
		return nil
	}
	want := []string{id(mine), id(shared), id(workspaceDash), id(project), id(fullDash), id(edges)}
	slices.Sort(want)
	if got := page(member); !slices.Equal(got, want) {
		t.Fatalf("member pages %v, want %v", got, want)
	}

	// A deleted view turns its widgets forbidden; deleting a dashboard hides it.
	_, res = issueRequest(t, owner, 200, "GET", a+"/views/"+engView, nil, "", "")
	issueRequest(t, owner, 204, "DELETE", a+"/views/"+engView, nil, res.Header.Get("ETag"), "")
	data, _ = issueRequest(t, member, 200, "GET", path+"/data?timeZone=UTC", nil, "", "")
	if w(0)["status"] != "ok" || w(1)["status"] != "forbidden" || w(6)["status"] != "forbidden" {
		t.Fatalf("deleted view widgets: %v", data)
	}
	workspacePath := dashboards + "/" + id(workspaceDash)
	_, res = issueRequest(t, admin, 200, "GET", workspacePath, nil, "", "")
	issueRequest(t, admin, 204, "DELETE", workspacePath, nil, res.Header.Get("ETag"), "")
	issueRequest(t, admin, 404, "GET", workspacePath, nil, "", "")
	issueRequest(t, member, 404, "GET", workspacePath+"/data?timeZone=UTC", nil, "", "")
	issueRequest(t, admin, 404, "DELETE", workspacePath, nil, `"2"`, "")
	if got := page(member); slices.Contains(got, id(workspaceDash)) || len(got) != len(want)-1 {
		t.Fatalf("deleted dashboard still listed: %v", got)
	}

	// Each accepted change has one audit entry and one outbox event for its dashboard.
	grouped := func(sql string) map[string][]string {
		rows, err := d.Owner.Query(t.Context(), sql)
		if err != nil {
			t.Fatal(err)
		}
		out := map[string][]string{}
		for rows.Next() {
			var action, target string
			if err := rows.Scan(&action, &target); err != nil {
				t.Fatal(err)
			}
			out[action] = append(out[action], target)
		}
		for _, ids := range out {
			slices.Sort(ids)
		}
		return out
	}
	sorted := func(ids ...string) []string { slices.Sort(ids); return ids }
	expected := map[string][]string{
		"dashboard.created": sorted(id(mine), id(shared), id(workspaceDash), id(elsewhere), id(project), id(fullDash), id(edges)),
		"dashboard.updated": sorted(id(shared), id(project), id(project)),
		"dashboard.deleted": {id(workspaceDash)},
	}
	audits := grouped(`SELECT action, target_id FROM audit_events WHERE action LIKE 'dashboard.%' AND target_type = 'dashboard'`)
	events := grouped(`SELECT type, resource_id::text FROM outbox_events WHERE type LIKE 'dashboard.%' AND resource_type = 'dashboard'`)
	if !maps.EqualFunc(audits, expected, slices.Equal) || !maps.EqualFunc(events, expected, slices.Equal) {
		t.Fatalf("audit %v\nevents %v\nwant %v", audits, events, expected)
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

// Card fields are stored as sent (empty means none, absent means all); unknown or repeated values are refused (ADR 0074).
func TestViewCardFields(t *testing.T) {
	_, owner, a, _, _ := bootMembershipServer(t)
	create := func(code int, key string, fields any) fieldObject {
		t.Helper()
		display := fieldObject{"layout": "board", "grouping": "none", "columns": []string{}}
		if fields != nil {
			display["cardFields"] = fields
		}
		view, _ := issueRequest(t, owner, code, "POST", a+"/views", fieldObject{"name": key, "scope": "personal", "query": fieldObject{}, "display": display}, "", key)
		return view
	}
	if d := create(201, "absent", nil)["display"].(map[string]any); d["cardFields"] != nil {
		t.Fatalf("absent card fields should stay absent: %v", d)
	}
	if d := create(201, "empty", []string{})["display"].(map[string]any); d["cardFields"] == nil || len(d["cardFields"].([]any)) != 0 {
		t.Fatalf("empty card fields should be stored: %v", d)
	}
	if d := create(201, "some", []string{"blocked", "labels"})["display"].(map[string]any); !slices.Equal(d["cardFields"].([]any), []any{"blocked", "labels"}) {
		t.Fatalf("card fields not stored in order: %v", d)
	}
	for key, fields := range map[string][]string{"unknown": {"title"}, "repeated": {"type", "type"}} {
		if p := create(422, key, fields); p["code"] != "invalid_saved_view" {
			t.Fatalf("%s card fields accepted: %v", key, p)
		}
	}
}

// Rows changed outside the API (or by an old import) must not break reads or other widgets.
func TestDashboardStoredDataRobustness(t *testing.T) {
	d, owner, a, _, _ := bootMembershipServer(t)
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := d.Owner.Exec(t.Context(), sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	good, _ := issueRequest(t, owner, 201, "POST", a+"/views", fieldObject{"name": "Good", "scope": "workspace", "query": fieldObject{}}, "", "good")
	broken, _ := issueRequest(t, owner, 201, "POST", a+"/views", fieldObject{"name": "Broken", "scope": "workspace", "query": fieldObject{}}, "", "broken")
	dash, _ := issueRequest(t, owner, 201, "POST", a+"/dashboards", fieldObject{"name": "D", "scope": "workspace", "widgets": []fieldObject{
		widget("view_count", 0, 0, 4, 2, fieldObject{"viewId": good["id"]}),
		widget("view_count", 4, 0, 4, 2, fieldObject{"viewId": broken["id"]}),
	}}, "", "")
	path := a + "/dashboards/" + dash["id"].(string)

	// A stored filter that no longer parses fails only its widget.
	exec(`UPDATE saved_views SET query = '{"filter":{"kind":"bogus"}}' WHERE id = $1`, broken["id"])
	data, _ := issueRequest(t, owner, 200, "GET", path+"/data?timeZone=UTC", nil, "", "")
	ws := data["widgets"].([]any)
	if ws[0].(map[string]any)["status"] != "ok" || ws[1].(map[string]any)["status"] != "error" || ws[1].(map[string]any)["reason"] != "invalid_filter" {
		t.Fatalf("invalid stored filter: %v", ws)
	}

	// Entries that are not widgets are skipped; a known kind with bad fields is an error widget.
	exec(`UPDATE dashboards SET widgets = jsonb_build_array(
		jsonb_build_object('kind', 'view_count', 'viewId', $2::text, 'x', 0, 'y', 0, 'w', 4, 'h', 2),
		'"garbage"'::jsonb, jsonb_build_object('kind', 'chart', 'x', 4, 'y', 0, 'w', 4, 'h', 2),
		jsonb_build_object('kind', 'view_list', 'viewId', $2::text, 'x', 4, 'y', 0, 'w', 40, 'h', 2, 'limit', 5)) WHERE id = $1`, dash["id"], good["id"])
	got, res := issueRequest(t, owner, 200, "GET", path, nil, "", "")
	if ws := got["widgets"].([]any); len(ws) != 2 || ws[1].(map[string]any)["kind"] != "view_list" {
		t.Fatalf("stored widgets: %v", got)
	}
	data, _ = issueRequest(t, owner, 200, "GET", path+"/data?timeZone=UTC", nil, "", "")
	ws = data["widgets"].([]any)
	if len(ws) != 2 || ws[0].(map[string]any)["status"] != "ok" || ws[1].(map[string]any)["status"] != "error" || ws[1].(map[string]any)["reason"] != "invalid_widget" {
		t.Fatalf("data for stored widgets: %v", ws)
	}
	if list, _ := issueRequest(t, owner, 200, "GET", a+"/dashboards", nil, "", ""); len(list["items"].([]any)) != 1 {
		t.Fatalf("list: %v", list)
	}
	exec(`UPDATE dashboards SET widgets = '[17]' WHERE id = $1`, dash["id"])
	issueRequest(t, owner, 200, "GET", path+"/data?timeZone=UTC", nil, "", "")
	issueRequest(t, owner, 204, "DELETE", path, nil, res.Header.Get("ETag"), "")

	// A stored background that is not a preset is omitted on read.
	exec(`UPDATE saved_views SET display = display || '{"background":"neon"}' WHERE id = $1`, good["id"])
	if view, _ := issueRequest(t, owner, 200, "GET", a+"/views/"+good["id"].(string), nil, "", ""); view["display"].(map[string]any)["background"] != nil {
		t.Fatalf("unknown background shown: %v", view)
	}
}

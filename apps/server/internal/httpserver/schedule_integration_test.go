//go:build integration

package httpserver_test

import (
	"encoding/json"
	"net/url"
	"slices"
	"strings"
	"testing"
)

func scheduleKeys(t *testing.T, body map[string]any) []string {
	t.Helper()
	var keys []string
	for _, row := range body["issues"].([]any) {
		keys = append(keys, row.(map[string]any)["title"].(string))
	}
	slices.Sort(keys)
	return keys
}

func planned(body map[string]any, field string) map[string]map[string]any {
	out := map[string]map[string]any{}
	for _, row := range body[field].([]any) {
		item := row.(map[string]any)
		out[item["issue"].(map[string]any)["title"].(string)] = item
	}
	return out
}

func TestScheduleAndReschedule(t *testing.T) {
	d, owner, a, b, _ := bootMembershipServer(t)
	member, memberID := registerWorkspaceMember(t, owner, a, "member@example.test", "member")
	viewer, viewerID := registerWorkspaceMember(t, owner, a, "viewer@example.test", "member")
	planner, plannerID := registerWorkspaceMember(t, owner, a, "planner@example.test", "member")
	outsider, _ := registerWorkspaceMember(t, owner, b, "outsider@example.test", "member")
	team := createTeamFixture(t, owner, a, "eng", "Engineering")
	secretTeam := createTeamFixture(t, owner, a, "secret", "Secret")
	eng := createProjectFixture(t, owner, a, team, "eng", "ENG", "Engineering")
	ops := createProjectFixture(t, owner, a, team, "ops", "OPS", "Operations")
	hidden := createProjectFixture(t, owner, a, secretTeam, "secret", "SEC", "Secret")
	putTeamFixture(t, owner, a, team, memberID, "member")
	grantFixture(t, owner, eng, "userId", viewerID, "viewer")
	plannerGrant := grantFixture(t, owner, eng, "userId", plannerID, "contributor")

	ids := map[string]string{}
	create := func(project, title, start, due string, extra fieldObject) {
		body := fieldObject{"projectId": leafID(project), "title": title}
		if start != "" {
			body["startDate"] = start
		}
		if due != "" {
			body["dueDate"] = due
		}
		for k, v := range extra {
			body[k] = v
		}
		row, _ := issueRequest(t, owner, 201, "POST", a+"/issues", body, "", "create-"+title)
		ids[title] = row["id"].(string)
	}
	create(eng, "A", "2027-01-01", "2027-01-05", fieldObject{"assigneeIds": []string{memberID}})
	create(eng, "B", "2027-01-06", "2027-01-08", nil)
	create(eng, "C", "2027-01-09", "2027-01-10", nil)
	create(eng, "Done", "2027-01-03", "2027-01-04", nil)
	create(eng, "Canceled", "2027-01-03", "2027-01-04", nil)
	create(eng, "Undated", "", "", nil)
	create(eng, "StartOnly", "2027-01-20", "", nil)
	create(eng, "DueOnly", "", "2027-01-25", nil)
	create(eng, "DueOutside", "", "2027-02-15", nil)
	create(ops, "X", "2027-01-02", "2027-01-03", nil)
	create(hidden, "S", "2027-01-02", "2027-01-03", nil)
	create(eng, "Later", "2027-06-01", "2027-06-02", nil)
	create(eng, "Hub", "2027-05-01", "2027-05-02", nil)
	issue := func(title string) string { return a + "/issues/" + ids[title] }
	block := func(from, to string) {
		issueRequest(t, owner, 201, "POST", issue(from)+"/relations", fieldObject{"kind": "blocks", "issueId": ids[to]}, workspaceVersion(t, owner, issue(from)), "rel-"+from+to)
	}
	for _, pair := range [][2]string{{"A", "B"}, {"B", "C"}, {"A", "Done"}, {"A", "Canceled"}, {"A", "X"}, {"A", "S"}, {"A", "Undated"}} {
		block(pair[0], pair[1])
	}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := d.Owner.Exec(t.Context(), sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`UPDATE issues SET status = 'done' WHERE id = $1`, ids["Done"])
	exec(`UPDATE issues SET status = 'canceled' WHERE id = $1`, ids["Canceled"])
	issueRequest(t, owner, 201, "POST", eng+"/milestones", fieldObject{"name": "Beta", "targetDate": "2027-01-20"}, "", "")
	issueRequest(t, owner, 201, "POST", eng+"/milestones", fieldObject{"name": "GA", "targetDate": "2027-09-01"}, "", "")
	issueRequest(t, owner, 201, "POST", ops+"/milestones", fieldObject{"name": "OpsM", "targetDate": "2027-01-21"}, "", "")
	issueRequest(t, owner, 201, "POST", hidden+"/milestones", fieldObject{"name": "Hidden", "targetDate": "2027-01-20"}, "", "")
	milestoneNames := func(body map[string]any) []string {
		var names []string
		for _, m := range body["milestones"].([]any) {
			names = append(names, m.(map[string]any)["name"].(string))
		}
		slices.Sort(names)
		return names
	}
	pairs := func(body map[string]any) [][2]string {
		var out [][2]string
		for _, dep := range body["dependencies"].([]any) {
			m := dep.(map[string]any)
			out = append(out, [2]string{m["fromIssueId"].(string), m["toIssueId"].(string)})
		}
		slices.SortFunc(out, func(x, y [2]string) int { return strings.Compare(x[0]+x[1], y[0]+y[1]) })
		return out
	}
	wantPairs := func(list ...[2]string) [][2]string {
		var out [][2]string
		for _, p := range list {
			out = append(out, [2]string{ids[p[0]], ids[p[1]]})
		}
		slices.SortFunc(out, func(x, y [2]string) int { return strings.Compare(x[0]+x[1], y[0]+y[1]) })
		return out
	}

	// Schedule: range, readable projects only, relations among returned issues, milestones.
	sched := a + "/schedule?from=2027-01-01&to=2027-01-31"
	body, _ := issueRequest(t, member, 200, "GET", sched, nil, "", "")
	if got := scheduleKeys(t, body); !slices.Equal(got, []string{"A", "B", "C", "Canceled", "Done", "DueOnly", "StartOnly", "X"}) ||
		body["truncated"] != false || body["milestonesTruncated"] != false || body["filterRedacted"] != false {
		t.Fatalf("schedule issues: %v %v", got, body)
	}
	if got := pairs(body); !slices.Equal(got, wantPairs([2]string{"A", "B"}, [2]string{"B", "C"}, [2]string{"A", "Done"}, [2]string{"A", "Canceled"}, [2]string{"A", "X"})) {
		t.Fatalf("dependencies among returned issues: %v", got)
	}
	for _, row := range body["issues"].([]any) {
		item := row.(map[string]any)
		switch item["title"] {
		case "Done":
			if item["statusCategory"] != "done" {
				t.Fatalf("status category: %v", item)
			}
		case "A":
			assignees := item["assigneeIds"].([]any)
			if item["key"] != "ENG-1" || item["startDate"] != "2027-01-01" || item["projectId"] != leafID(eng) || len(assignees) != 1 || assignees[0] != memberID {
				t.Fatalf("schedule issue fields: %v", item)
			}
		case "X":
			if item["projectId"] != leafID(ops) || len(item["assigneeIds"].([]any)) != 0 {
				t.Fatalf("schedule issue fields: %v", item)
			}
		case "StartOnly":
			if item["startDate"] != "2027-01-20" || item["dueDate"] != nil {
				t.Fatalf("start-only issue: %v", item)
			}
		}
	}
	if got := milestoneNames(body); !slices.Equal(got, []string{"Beta", "OpsM"}) {
		t.Fatalf("milestones: %v", got)
	}
	// An issue spanning the whole range is included.
	if body, _ := issueRequest(t, member, 200, "GET", a+"/schedule?from=2027-01-07&to=2027-01-07", nil, "", ""); !slices.Equal(scheduleKeys(t, body), []string{"B"}) {
		t.Fatalf("spanning issue: %v", scheduleKeys(t, body))
	}
	filter, _ := json.Marshal(fieldObject{"kind": "project", "id": leafID(ops)})
	body, _ = issueRequest(t, member, 200, "GET", sched+"&filter="+url.QueryEscape(string(filter)), nil, "", "")
	if !slices.Equal(scheduleKeys(t, body), []string{"X"}) || !slices.Equal(milestoneNames(body), []string{"OpsM"}) {
		t.Fatalf("filtered schedule: %v", body)
	}
	view, _ := issueRequest(t, member, 201, "POST", a+"/views", fieldObject{"name": "Eng", "scope": "personal",
		"query": fieldObject{"filter": fieldObject{"kind": "project", "id": leafID(eng)}}}, "", "view")
	body, _ = issueRequest(t, member, 200, "GET", sched+"&viewId="+view["id"].(string), nil, "", "")
	if !slices.Equal(scheduleKeys(t, body), []string{"A", "B", "C", "Canceled", "Done", "DueOnly", "StartOnly"}) || !slices.Equal(milestoneNames(body), []string{"Beta"}) {
		t.Fatalf("view schedule: %v %v", scheduleKeys(t, body), milestoneNames(body))
	}
	issueRequest(t, viewer, 404, "GET", sched+"&viewId="+view["id"].(string), nil, "", "")
	// A shared view whose filter the caller cannot fully see says so.
	secret, _ := issueRequest(t, owner, 201, "POST", a+"/views", fieldObject{"name": "Secret", "scope": "workspace",
		"query": fieldObject{"filter": fieldObject{"kind": "project", "id": leafID(hidden)}}}, "", "secret-view")
	body, _ = issueRequest(t, member, 200, "GET", sched+"&viewId="+secret["id"].(string), nil, "", "")
	if body["filterRedacted"] != true || len(body["issues"].([]any)) != 0 {
		t.Fatalf("redacted view: %v", body)
	}
	body, _ = issueRequest(t, owner, 200, "GET", sched+"&viewId="+secret["id"].(string), nil, "", "")
	if body["filterRedacted"] != false || !slices.Equal(scheduleKeys(t, body), []string{"S"}) {
		t.Fatalf("owner view: %v", body)
	}
	hiddenFilter, _ := json.Marshal(fieldObject{"kind": "project", "id": leafID(hidden)})
	issueRequest(t, member, 422, "GET", sched+"&filter="+url.QueryEscape(string(hiddenFilter)), nil, "", "")
	issueRequest(t, member, 422, "GET", sched+"&filter=%7Bnot-json", nil, "", "")
	if p, _ := issueRequest(t, member, 422, "GET", sched+"&filter="+url.QueryEscape(strings.Repeat(" ", 8200)+string(filter)), nil, "", ""); p["code"] != "invalid_issue_filter" {
		t.Fatalf("long filter: %v", p)
	}
	issueRequest(t, member, 422, "GET", sched+"&filter="+url.QueryEscape(string(filter))+"&viewId="+view["id"].(string), nil, "", "")
	issueRequest(t, member, 422, "GET", a+"/schedule?from=2027-02-01&to=2027-01-01", nil, "", "")
	issueRequest(t, member, 422, "GET", a+"/schedule?from=2027-01-01&to=2028-02-05", nil, "", "") // 401 days
	issueRequest(t, member, 200, "GET", a+"/schedule?from=2027-01-01&to=2028-02-04", nil, "", "") // 400 days
	issueRequest(t, outsider, 404, "GET", sched, nil, "", "")
	body, _ = issueRequest(t, owner, 200, "GET", sched, nil, "", "")
	if !slices.Contains(scheduleKeys(t, body), "S") || !slices.Equal(milestoneNames(body), []string{"Beta", "Hidden", "OpsM"}) ||
		!slices.Contains(pairs(body), wantPairs([2]string{"A", "S"})[0]) {
		t.Fatalf("owner sees the secret project: %v", body)
	}

	// Truncation: exactly 2,000 is complete, 2,001 is truncated.
	bulk := func(from, count int) {
		exec(`INSERT INTO issues (workspace_id, project_id, number, title, type_key, status, priority, description, start_date, due_date)
			SELECT workspace_id, project_id, $2 + g, 'Bulk', type_key, status, priority, description, '2027-03-01', '2027-03-01'
			FROM issues, generate_series(1, $3) g WHERE id = $1`, ids["Later"], from, count)
	}
	march := a + "/schedule?from=2027-03-01&to=2027-03-31"
	bulk(1000, 2000)
	if body, _ := issueRequest(t, member, 200, "GET", march, nil, "", ""); body["truncated"] != false || len(body["issues"].([]any)) != 2000 {
		t.Fatalf("2,000 issues: %v %d", body["truncated"], len(body["issues"].([]any)))
	}
	bulk(3000, 1)
	if body, _ := issueRequest(t, member, 200, "GET", march, nil, "", ""); body["truncated"] != true || len(body["issues"].([]any)) != 2000 {
		t.Fatalf("truncation: %v %d", body["truncated"], len(body["issues"].([]any)))
	}
	exec(`INSERT INTO milestones (workspace_id, project_id, name, target_date)
		SELECT workspace_id, project_id, 'April ' || g, '2027-04-01'::date + (g % 28) FROM issues, generate_series(1, 501) g WHERE id = $1`, ids["Later"])
	if body, _ := issueRequest(t, member, 200, "GET", a+"/schedule?from=2027-04-01&to=2027-04-30", nil, "", ""); body["milestonesTruncated"] != true || len(body["milestones"].([]any)) != 500 {
		t.Fatalf("milestone truncation: %v %d", body["milestonesTruncated"], len(body["milestones"].([]any)))
	}

	// Preview: authorization and limits.
	preview := func(c *client, want int, title string, dates fieldObject) map[string]any {
		body, _ := issueRequest(t, c, want, "POST", issue(title)+"/reschedule-preview", dates, "", "")
		return body
	}
	move := fieldObject{"startDate": "2027-01-03", "dueDate": "2027-01-10"}
	preview(viewer, 403, "A", move)
	preview(outsider, 404, "A", move)
	preview(member, 404, "S", move)
	preview(member, 422, "A", fieldObject{})
	preview(member, 422, "A", fieldObject{"startDate": "2027-01-11", "dueDate": "2027-01-10"})
	exec(`WITH fan AS (INSERT INTO issues (workspace_id, project_id, number, title, type_key, status, priority, description)
			SELECT workspace_id, project_id, 5000 + g, 'Fan', type_key, status, priority, description FROM issues, generate_series(1, 500) g WHERE id = $1
			RETURNING workspace_id, id)
		INSERT INTO issue_relations (workspace_id, kind, from_issue_id, to_issue_id) SELECT workspace_id, 'blocks', $1, id FROM fan`, ids["Hub"])
	if p := preview(member, 422, "Hub", fieldObject{"dueDate": "2027-05-03"}); p["code"] != "reschedule_too_large" {
		t.Fatalf("too many successors: %v", p)
	}

	counts := func() [2]int {
		var c [2]int
		if err := d.Owner.QueryRow(t.Context(), `SELECT (SELECT count(*) FROM outbox_events), (SELECT count(*) FROM audit_events)`).Scan(&c[0], &c[1]); err != nil {
			t.Fatal(err)
		}
		return c
	}
	dates := func(title string) [2]any {
		got, _ := issueRequest(t, owner, 200, "GET", issue(title), nil, "", "")
		return [2]any{got["startDate"], got["dueDate"]}
	}
	original := map[string][2]any{"A": {"2027-01-01", "2027-01-05"}, "B": {"2027-01-06", "2027-01-08"}, "C": {"2027-01-09", "2027-01-10"}}
	unchanged := func(step string, before [2]int) {
		t.Helper()
		for title, want := range original {
			if got := dates(title); got != want {
				t.Fatalf("%s: %s changed to %v", step, title, got)
			}
		}
		if after := counts(); after != before {
			t.Fatalf("%s: events/audit %v → %v", step, before, after)
		}
	}
	before := counts()
	plan := preview(member, 200, "A", move)
	changes, conflicts := planned(plan, "changes"), planned(plan, "conflicts")
	if len(changes) != 3 || changes["B"]["startDate"] != "2027-01-11" || changes["B"]["dueDate"] != "2027-01-13" || changes["B"]["oldStartDate"] != "2027-01-06" ||
		changes["C"]["startDate"] != "2027-01-14" || changes["C"]["dueDate"] != "2027-01-15" || changes["A"]["dueDate"] != "2027-01-10" {
		t.Fatalf("changes: %v", changes)
	}
	if len(conflicts) != 4 || conflicts["Done"]["reason"] != "closed" || conflicts["Canceled"]["reason"] != "closed" ||
		conflicts["X"]["reason"] != "other_project" || conflicts["Undated"]["reason"] != "no_dates" {
		t.Fatalf("conflicts (the hidden successor must not appear): %v", conflicts)
	}
	unchanged("preview", before)

	apply := func(c *client, want int, title string, token any) map[string]any {
		body, _ := issueRequest(t, c, want, "POST", issue(title)+"/reschedule", fieldObject{"token": token}, "", "")
		return body
	}
	// Another user's token, another issue, an unknown token.
	if p := apply(owner, 403, "A", plan["token"]); p["code"] != "forbidden" {
		t.Fatalf("other user's token: %v", p)
	}
	apply(viewer, 403, "A", plan["token"])
	apply(member, 409, "B", plan["token"])
	apply(member, 409, "A", "unknown")
	apply(outsider, 404, "A", plan["token"])
	unchanged("rejected tokens", before)

	// Stale: B changes after the preview; nothing is applied.
	issueRequest(t, member, 200, "PATCH", issue("B"), fieldObject{"priority": "high"}, workspaceVersion(t, member, issue("B")), "")
	before = counts()
	if p := apply(member, 409, "A", plan["token"]); p["code"] != "reschedule_plan_stale" {
		t.Fatalf("stale plan: %v", p)
	}
	unchanged("stale", before)

	// Expired.
	plan = preview(member, 200, "A", move)
	exec(`UPDATE reschedule_plans SET expires_at = now() - interval '1 second'`)
	if p := apply(member, 409, "A", plan["token"]); p["code"] != "reschedule_plan_invalid" {
		t.Fatalf("expired plan: %v", p)
	}
	unchanged("expired", before)

	// The caller lost edit access after the preview: their own token is 403.
	plan = preview(planner, 200, "A", move)
	workspaceRequest(t, owner, 204, "DELETE", eng+"/grants/"+plannerGrant, nil, workspacePrecondition(workspaceVersion(t, owner, eng)))
	grantFixture(t, owner, eng, "userId", plannerID, "viewer")
	before = counts()
	apply(planner, 403, "A", plan["token"])
	unchanged("downgraded caller", before)

	// All or none: the second planned update (B) fails inside the transaction after A was
	// updated; everything rolls back. B's status is made invalid without changing its
	// version, so the plan itself is still current.
	plan = preview(member, 200, "A", move)
	var status string
	if err := d.Owner.QueryRow(t.Context(), `SELECT status FROM issues WHERE id = $1`, ids["B"]).Scan(&status); err != nil {
		t.Fatal(err)
	}
	exec(`UPDATE issues SET status = 'bogus' WHERE id = $1`, ids["B"])
	if p := apply(member, 422, "A", plan["token"]); p["code"] != "invalid_issue_workflow" {
		t.Fatalf("failing update: %v", p)
	}
	unchanged("failed update", before)
	exec(`UPDATE issues SET status = $2 WHERE id = $1`, ids["B"], status)

	// Apply: all changes, audit and events per issue; the token works once.
	plan = preview(member, 200, "A", move)
	before = counts()
	var auditMark string
	var outboxMark int64
	if err := d.Owner.QueryRow(t.Context(), `SELECT (SELECT id::text FROM audit_events ORDER BY id DESC LIMIT 1), (SELECT max(seq) FROM outbox_events)`).Scan(&auditMark, &outboxMark); err != nil {
		t.Fatal(err)
	}
	result := apply(member, 200, "A", plan["token"])
	if items := result["items"].([]any); len(items) != 3 {
		t.Fatalf("applied: %v", items)
	}
	for title, want := range map[string][2]any{"A": {"2027-01-03", "2027-01-10"}, "B": {"2027-01-11", "2027-01-13"}, "C": {"2027-01-14", "2027-01-15"},
		"Done": {"2027-01-03", "2027-01-04"}, "Canceled": {"2027-01-03", "2027-01-04"}, "X": {"2027-01-02", "2027-01-03"}} {
		if got := dates(title); got != want {
			t.Fatalf("%s dates after apply: %v", title, got)
		}
	}
	var updated, events []string
	if err := d.Owner.QueryRow(t.Context(), `SELECT
		(SELECT array_agg(target_id ORDER BY target_id) FROM audit_events WHERE id > $1::uuid AND action = 'issue.updated' AND actor_user_id = $3),
		(SELECT array_agg(resource_id::text ORDER BY resource_id::text) FROM outbox_events WHERE seq > $2 AND type = 'issue.updated')`,
		auditMark, outboxMark, memberID).Scan(&updated, &events); err != nil {
		t.Fatal(err)
	}
	want := []string{ids["A"], ids["B"], ids["C"]}
	slices.Sort(want)
	if !slices.Equal(updated, want) || !slices.Equal(events, want) {
		t.Fatalf("audit %v, events %v, want one each for %v", updated, events, want)
	}
	if after := counts(); after[1]-before[1] != 3 {
		t.Fatalf("apply wrote %d audit records", after[1]-before[1])
	}
	apply(member, 409, "A", plan["token"])
}

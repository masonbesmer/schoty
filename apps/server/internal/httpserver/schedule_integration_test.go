//go:build integration

package httpserver_test

import (
	"encoding/json"
	"net/url"
	"slices"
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
	member, memberID := registerOrgMember(t, owner, a, "member@example.test", "member")
	viewer, viewerID := registerOrgMember(t, owner, a, "viewer@example.test", "member")
	outsider, _ := registerOrgMember(t, owner, b, "outsider@example.test", "member")
	team := createTeamFixture(t, owner, a, "eng", "Engineering")
	secretTeam := createTeamFixture(t, owner, a, "secret", "Secret")
	eng := createProjectFixture(t, owner, a, team, "eng", "ENG", "Engineering")
	ops := createProjectFixture(t, owner, a, team, "ops", "OPS", "Operations")
	hidden := createProjectFixture(t, owner, a, secretTeam, "secret", "SEC", "Secret")
	putTeamFixture(t, owner, a, team, memberID, "member")
	grantFixture(t, owner, eng, "userId", viewerID, "viewer")

	ids := map[string]string{}
	create := func(project, title, start, due string) {
		body := fieldObject{"projectId": leafID(project), "title": title}
		if start != "" {
			body["startDate"] = start
		}
		if due != "" {
			body["dueDate"] = due
		}
		row, _ := issueRequest(t, owner, 201, "POST", a+"/issues", body, "", "create-"+title)
		ids[title] = row["id"].(string)
	}
	create(eng, "A", "2027-01-01", "2027-01-05")
	create(eng, "B", "2027-01-06", "2027-01-08")
	create(eng, "C", "2027-01-09", "2027-01-10")
	create(eng, "Done", "2027-01-03", "2027-01-04")
	create(eng, "Undated", "", "")
	create(ops, "X", "2027-01-02", "2027-01-03")
	create(hidden, "S", "2027-01-02", "2027-01-03")
	create(eng, "Later", "2027-06-01", "2027-06-02")
	issue := func(title string) string { return a + "/issues/" + ids[title] }
	block := func(from, to string) {
		issueRequest(t, owner, 201, "POST", issue(from)+"/relations", fieldObject{"kind": "blocks", "issueId": ids[to]}, orgVersion(t, owner, issue(from)), "rel-"+from+to)
	}
	for _, pair := range [][2]string{{"A", "B"}, {"B", "C"}, {"A", "Done"}, {"A", "X"}, {"A", "S"}, {"A", "Undated"}} {
		block(pair[0], pair[1])
	}
	if _, err := d.Owner.Exec(t.Context(), `UPDATE issues SET status = 'done' WHERE id = $1`, ids["Done"]); err != nil {
		t.Fatal(err)
	}
	issueRequest(t, owner, 201, "POST", eng+"/milestones", fieldObject{"name": "Beta", "targetDate": "2027-01-20"}, "", "")
	issueRequest(t, owner, 201, "POST", eng+"/milestones", fieldObject{"name": "GA", "targetDate": "2027-09-01"}, "", "")
	issueRequest(t, owner, 201, "POST", hidden+"/milestones", fieldObject{"name": "Hidden", "targetDate": "2027-01-20"}, "", "")

	// Schedule: range, readable projects only, relations among returned issues, milestones.
	sched := a + "/schedule?from=2027-01-01&to=2027-01-31"
	body, _ := issueRequest(t, member, 200, "GET", sched, nil, "", "")
	if got := scheduleKeys(t, body); !slices.Equal(got, []string{"A", "B", "C", "Done", "X"}) || body["truncated"] != false {
		t.Fatalf("schedule issues: %v", got)
	}
	if deps := body["dependencies"].([]any); len(deps) != 4 {
		t.Fatalf("dependencies among returned issues: %v", deps)
	}
	for _, row := range body["issues"].([]any) {
		item := row.(map[string]any)
		if item["title"] == "Done" && item["statusCategory"] != "done" || item["title"] == "A" && (item["key"] != "ENG-1" || item["startDate"] != "2027-01-01") {
			t.Fatalf("schedule issue fields: %v", item)
		}
	}
	if ms := body["milestones"].([]any); len(ms) != 1 || ms[0].(map[string]any)["name"] != "Beta" {
		t.Fatalf("milestones: %v", ms)
	}
	// An issue spanning the whole range is included.
	if body, _ := issueRequest(t, member, 200, "GET", a+"/schedule?from=2027-01-07&to=2027-01-07", nil, "", ""); !slices.Equal(scheduleKeys(t, body), []string{"B"}) {
		t.Fatalf("spanning issue: %v", scheduleKeys(t, body))
	}
	filter, _ := json.Marshal(fieldObject{"kind": "project", "id": leafID(ops)})
	body, _ = issueRequest(t, member, 200, "GET", sched+"&filter="+url.QueryEscape(string(filter)), nil, "", "")
	if !slices.Equal(scheduleKeys(t, body), []string{"X"}) || len(body["milestones"].([]any)) != 0 {
		t.Fatalf("filtered schedule: %v", body)
	}
	view, _ := issueRequest(t, member, 201, "POST", a+"/views", fieldObject{"name": "Eng", "scope": "personal",
		"query": fieldObject{"filter": fieldObject{"kind": "project", "id": leafID(eng)}}}, "", "view")
	body, _ = issueRequest(t, member, 200, "GET", sched+"&viewId="+view["id"].(string), nil, "", "")
	if !slices.Equal(scheduleKeys(t, body), []string{"A", "B", "C", "Done"}) {
		t.Fatalf("view schedule: %v", scheduleKeys(t, body))
	}
	issueRequest(t, viewer, 404, "GET", sched+"&viewId="+view["id"].(string), nil, "", "")
	hiddenFilter, _ := json.Marshal(fieldObject{"kind": "project", "id": leafID(hidden)})
	issueRequest(t, member, 422, "GET", sched+"&filter="+url.QueryEscape(string(hiddenFilter)), nil, "", "")
	issueRequest(t, member, 422, "GET", sched+"&filter=%7Bnot-json", nil, "", "")
	issueRequest(t, member, 422, "GET", sched+"&filter="+url.QueryEscape(string(filter))+"&viewId="+view["id"].(string), nil, "", "")
	issueRequest(t, member, 422, "GET", a+"/schedule?from=2027-02-01&to=2027-01-01", nil, "", "")
	issueRequest(t, member, 422, "GET", a+"/schedule?from=2027-01-01&to=2028-02-06", nil, "", "")
	issueRequest(t, member, 200, "GET", a+"/schedule?from=2027-01-01&to=2028-02-05", nil, "", "")
	issueRequest(t, outsider, 404, "GET", sched, nil, "", "")
	if body, _ := issueRequest(t, owner, 200, "GET", sched, nil, "", ""); !slices.Contains(scheduleKeys(t, body), "S") || len(body["milestones"].([]any)) != 2 {
		t.Fatalf("owner sees the secret project: %v", body)
	}

	// Truncation at 2,000 issues.
	if _, err := d.Owner.Exec(t.Context(), `INSERT INTO issues (org_id, project_id, number, title, type_key, status, priority, description, start_date, due_date)
		SELECT org_id, project_id, 1000 + g, 'Bulk', type_key, status, priority, description, '2027-03-01', '2027-03-01'
		FROM issues, generate_series(1, 2001) g WHERE id = $1`, ids["Later"]); err != nil {
		t.Fatal(err)
	}
	body, _ = issueRequest(t, member, 200, "GET", a+"/schedule?from=2027-03-01&to=2027-03-31", nil, "", "")
	if body["truncated"] != true || len(body["issues"].([]any)) != 2000 {
		t.Fatalf("truncation: %v %d", body["truncated"], len(body["issues"].([]any)))
	}

	// Preview: authorization.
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

	var outbox, audits int
	counts := func() (int, int) {
		var o, au int
		if err := d.Owner.QueryRow(t.Context(), `SELECT (SELECT count(*) FROM outbox_events), (SELECT count(*) FROM audit_events)`).Scan(&o, &au); err != nil {
			t.Fatal(err)
		}
		return o, au
	}
	outbox, audits = counts()
	plan := preview(member, 200, "A", move)
	changes, conflicts := planned(plan, "changes"), planned(plan, "conflicts")
	if len(changes) != 3 || changes["B"]["startDate"] != "2027-01-11" || changes["B"]["dueDate"] != "2027-01-13" || changes["B"]["oldStartDate"] != "2027-01-06" ||
		changes["C"]["startDate"] != "2027-01-14" || changes["C"]["dueDate"] != "2027-01-15" || changes["A"]["dueDate"] != "2027-01-10" {
		t.Fatalf("changes: %v", changes)
	}
	if len(conflicts) != 3 || conflicts["Done"]["reason"] != "closed" || conflicts["X"]["reason"] != "other_project" || conflicts["Undated"]["reason"] != "no_dates" {
		t.Fatalf("conflicts (the hidden successor must not appear): %v", conflicts)
	}
	if o, au := counts(); o != outbox || au != audits {
		t.Fatal("preview wrote events or audit records")
	}
	if got, _ := issueRequest(t, member, 200, "GET", issue("A"), nil, "", ""); got["dueDate"] != "2027-01-05" || got["version"] != changes["A"]["version"] {
		t.Fatalf("preview changed the issue: %v", got)
	}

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

	// Stale: B changes after the preview; nothing is applied.
	issueRequest(t, member, 200, "PATCH", issue("B"), fieldObject{"priority": "high"}, orgVersion(t, member, issue("B")), "")
	if p := apply(member, 409, "A", plan["token"]); p["code"] != "reschedule_plan_stale" {
		t.Fatalf("stale plan: %v", p)
	}
	if got, _ := issueRequest(t, member, 200, "GET", issue("A"), nil, "", ""); got["dueDate"] != "2027-01-05" {
		t.Fatal("stale plan applied a change")
	}

	// Expired.
	plan = preview(member, 200, "A", move)
	if _, err := d.Owner.Exec(t.Context(), `UPDATE reschedule_plans SET expires_at = now() - interval '1 second'`); err != nil {
		t.Fatal(err)
	}
	if p := apply(member, 409, "A", plan["token"]); p["code"] != "reschedule_plan_invalid" {
		t.Fatalf("expired plan: %v", p)
	}

	// Apply: all changes, audit and events per issue; the token works once.
	plan = preview(member, 200, "A", move)
	outbox, audits = counts()
	var auditMark string
	var outboxMark int64
	if err := d.Owner.QueryRow(t.Context(), `SELECT (SELECT id::text FROM audit_events ORDER BY id DESC LIMIT 1), (SELECT max(seq) FROM outbox_events)`).Scan(&auditMark, &outboxMark); err != nil {
		t.Fatal(err)
	}
	result := apply(member, 200, "A", plan["token"])
	if items := result["items"].([]any); len(items) != 3 {
		t.Fatalf("applied: %v", items)
	}
	for title, dates := range map[string][2]string{"A": {"2027-01-03", "2027-01-10"}, "B": {"2027-01-11", "2027-01-13"}, "C": {"2027-01-14", "2027-01-15"},
		"Done": {"2027-01-03", "2027-01-04"}, "X": {"2027-01-02", "2027-01-03"}} {
		got, _ := issueRequest(t, owner, 200, "GET", issue(title), nil, "", "")
		if got["startDate"] != dates[0] || got["dueDate"] != dates[1] {
			t.Fatalf("%s dates after apply: %v %v", title, got["startDate"], got["dueDate"])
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
	if o, au := counts(); o-outbox < 3 || au-audits != 3 {
		t.Fatalf("apply wrote %d events and %d audit records", o-outbox, au-audits)
	}
	apply(member, 409, "A", plan["token"])
}

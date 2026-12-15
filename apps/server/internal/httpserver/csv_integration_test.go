//go:build integration

package httpserver_test

import (
	"bytes"
	"context"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"schoty/internal/db/dbtest"
	"schoty/internal/httpserver"
)

// csvForm builds a multipart import request from the file and the other parts.
func csvForm(t *testing.T, file string, parts map[string]string) (string, string) {
	t.Helper()
	var body bytes.Buffer
	w := multipart.NewWriter(&body)
	f, err := w.CreateFormFile("file", "issues.csv")
	if err != nil {
		t.Fatal(err)
	}
	_, _ = f.Write([]byte(file))
	for k, v := range parts {
		if err := w.WriteField(k, v); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	return body.String(), w.FormDataContentType()
}

func csvImport(t *testing.T, c *client, want int, path, key, file string, parts map[string]string) map[string]any {
	t.Helper()
	body, contentType := csvForm(t, file, parts)
	headers := map[string]string{"Origin": origin, "Content-Type": contentType}
	if key != "" {
		headers["Idempotency-Key"] = key
	}
	code, out, _ := c.do("POST", path, body, headers)
	if code != want {
		t.Fatalf("POST %s: got %d (%v), want %d", path, code, out["code"], want)
	}
	return out
}

func csvFixture(t *testing.T, name string) string {
	t.Helper()
	raw, err := os.ReadFile("../tenancy/testdata/csv/" + name)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

// csvRows returns each row's outcome and its errors as field:code.
func csvRows(t *testing.T, result map[string]any) ([]string, [][]string) {
	t.Helper()
	var outcomes []string
	var errs [][]string
	for _, r := range result["rows"].([]any) {
		row := r.(map[string]any)
		outcomes = append(outcomes, row["outcome"].(string))
		var e []string
		for _, x := range row["errors"].([]any) {
			e = append(e, x.(map[string]any)["field"].(string)+":"+x.(map[string]any)["code"].(string))
		}
		errs = append(errs, e)
	}
	return outcomes, errs
}

func countRows(t *testing.T, d *dbtest.DB, query string, args ...any) int {
	t.Helper()
	var n int
	if err := d.Owner.QueryRow(context.Background(), query, args...).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

// bindClosedBuiltIn binds every issue type of the project to a copy of the built-in workflow with
// open transitions off (ADR 0093), so only its defined transitions move issues.
func bindClosedBuiltIn(t *testing.T, owner *client, workspace, project string) {
	t.Helper()
	status := func(id, name, category string) fieldObject {
		return fieldObject{"id": id, "name": name, "category": category, "color": "#64748b"}
	}
	edge := func(id, name, from, to string) fieldObject {
		return fieldObject{"id": "00000000-0000-4000-8000-00000000000" + id, "name": name, "from": from, "to": to}
	}
	flow := draftWorkflow(t, owner, workspace, workflowBody("backlog", []fieldObject{status("backlog", "Backlog", "backlog"), status("todo", "To do", "todo"),
		status("active", "In progress", "active"), status("done", "Done", "done"), status("canceled", "Canceled", "canceled")}, []fieldObject{
		edge("1", "Plan", "backlog", "todo"), edge("2", "Start", "todo", "active"), edge("3", "Complete", "active", "done"),
		edge("4", "Cancel", "active", "canceled"), edge("5", "Reopen", "done", "todo"), edge("6", "Reopen", "canceled", "todo")}))
	publishWorkflow(t, owner, flow, `"1"`, "closed-built-in", nil)
	issueRequest(t, owner, 200, "PUT", flow+"/settings", fieldObject{"openTransitions": false}, `"2"`, "")
	types, _ := issueRequest(t, owner, 200, "GET", project+"/issue-types", nil, "", "")
	for _, item := range types["items"].([]any) {
		kind := item.(map[string]any)["type"].(map[string]any)["key"].(string)
		issueRequest(t, owner, 200, "PUT", project+"/issue-types/"+kind+"/workflow", fieldObject{"workflowId": leafID(flow), "version": 1}, workspaceVersion(t, owner, project), "")
	}
}

func TestCSVImport(t *testing.T) {
	d, owner, a, b, _ := bootServer(t, httpserver.Deps{CSVImportsPerMinute: 1000})
	lead, leadID := registerWorkspaceMember(t, owner, a, "lead@example.test", "member")
	writer, writerID := registerWorkspaceMember(t, owner, a, "writer@example.test", "member")
	viewer, viewerID := registerWorkspaceMember(t, owner, a, "viewer@example.test", "member")
	registerWorkspaceMember(t, owner, a, "guest@example.test", "guest")
	outsider, _ := registerWorkspaceMember(t, owner, b, "outsider@example.test", "member")
	project := createProjectFixture(t, owner, a, "eng", "ENG", "Engineering")
	grantFixture(t, owner, project, leadID, "manager")
	grantFixture(t, owner, project, writerID, "contributor")
	grantFixture(t, owner, project, viewerID, "viewer")
	bindClosedBuiltIn(t, owner, a, project)
	issueRequest(t, owner, 201, "POST", a+"/labels", map[string]string{"name": "Billing"}, "", "")
	issueRequest(t, owner, 201, "POST", a+"/labels", map[string]string{"name": "Auth"}, "", "")
	preview, imports := project+"/imports/csv/preview", project+"/imports/csv"
	jira := csvFixture(t, "jira.csv")
	fallback := map[string]string{"preset": "jira", "statusFallback": "initial"}
	issues := func() int {
		return countRows(t, d, `SELECT count(*) FROM issues WHERE project_id = $1`, leafID(project))
	}
	writes := func() [4]int {
		return [4]int{issues(), countRows(t, d, `SELECT count(*) FROM labels`), countRows(t, d, `SELECT count(*) FROM audit_events`),
			countRows(t, d, `SELECT count(*) FROM outbox_events`)}
	}

	// Authorization: viewer 403, another workspace 404, before the file is read.
	csvImport(t, viewer, 403, preview, "", jira, fallback)
	csvImport(t, viewer, 403, imports, "v", jira, fallback)
	csvImport(t, outsider, 404, preview, "", jira, fallback)
	csvImport(t, outsider, 404, imports, "o", jira, fallback)
	csvImport(t, owner, 404, strings.Replace(preview, a, b, 1), "", jira, fallback)

	// Preview as a contributor: the unknown label "reports" is a row error, labels are
	// never created for contributors; unreachable statuses fall back. Nothing is written.
	before := writes()
	out := csvImport(t, writer, 200, preview, "", jira, fallback)
	outcomes, errs := csvRows(t, out)
	if out["committed"] != false || !slices.Equal(outcomes, []string{"failed", "valid", "valid"}) || !slices.Equal(errs[0], []string{"labels:unknown_label"}) {
		t.Fatalf("contributor preview: %v %v", outcomes, errs)
	}
	rows := out["rows"].([]any)
	if r := rows[1].(map[string]any); r["statusFallback"] != true || r["status"] != "backlog" || r["title"] != "Login page crashes on empty password" || r["key"] != nil {
		t.Fatalf("fallback row: %v", r)
	}
	if m := out["mapping"].(map[string]any); m["Summary"] != "title" || m["Issue key"] != "externalKey" || m["Assignee"] != nil || len(out["headers"].([]any)) != 20 {
		t.Fatalf("preset mapping: %v", out["mapping"])
	}
	// Without the fallback "In Progress" (one step past "To do") and "Done" are unreachable.
	out = csvImport(t, writer, 200, preview, "", jira, map[string]string{"preset": "jira"})
	if _, errs = csvRows(t, out); !slices.Equal(errs[1], []string{"status:status_unreachable"}) || !slices.Equal(errs[2], []string{"status:status_unreachable"}) {
		t.Fatalf("unreachable statuses: %v", errs)
	}
	// A manager's preview shows the label it would create, still without writing.
	out = csvImport(t, lead, 200, preview, "", jira, fallback)
	outcomes, _ = csvRows(t, out)
	if r := out["rows"].([]any)[0].(map[string]any); !slices.Equal(outcomes, []string{"valid", "valid", "valid"}) || fmt.Sprint(r["newLabels"]) != "[reports]" || r["status"] != "todo" {
		t.Fatalf("manager preview: %v %v", outcomes, r)
	}
	if after := writes(); after != before {
		t.Fatalf("preview wrote: %v -> %v", before, after)
	}

	// All or nothing: the contributor's import with one failing row creates nothing.
	out = csvImport(t, writer, 200, imports, "writer-1", jira, fallback)
	if outcomes, _ = csvRows(t, out); out["committed"] != false || !slices.Equal(outcomes, []string{"failed", "not_applied", "not_applied"}) {
		t.Fatalf("failed import: %v", out)
	}
	if after := writes(); after != before {
		t.Fatalf("failed import wrote: %v -> %v", before, after)
	}
	if n := countRows(t, d, `SELECT count(*) FROM csv_imports`); n != 0 {
		t.Fatalf("failed import recorded: %d", n)
	}

	// The manager imports: labels created, keys with external keys, normal audit and events.
	out = csvImport(t, lead, 200, imports, "lead-1", jira, fallback)
	if out["committed"] != true {
		t.Fatalf("import: %v", out)
	}
	var keys, external []string
	for _, r := range out["rows"].([]any) {
		row := r.(map[string]any)
		keys, external = append(keys, row["key"].(string)), append(external, row["externalKey"].(string))
		if row["outcome"] != "created" || row["title"] != nil {
			t.Fatalf("created row: %v", row)
		}
	}
	if !slices.Equal(keys, []string{"ENG-1", "ENG-2", "ENG-3"}) || !slices.Equal(external, []string{"SAMPLE-1", "SAMPLE-2", "SAMPLE-3"}) {
		t.Fatalf("keys %v %v", keys, external)
	}
	first, _ := issueRequest(t, lead, 200, "GET", a+"/issues/"+out["rows"].([]any)[0].(map[string]any)["issueId"].(string), nil, "", "")
	desc, _ := json.Marshal(first["description"])
	if first["status"] != "todo" || first["priority"] != "medium" || first["dueDate"] != "2027-01-15" || first["startDate"] != "2027-01-04" ||
		len(first["labelIds"].([]any)) != 2 || !strings.Contains(string(desc), `Include a \"totals\" row, then email it.`) {
		t.Fatalf("imported issue: %v %s", first, desc)
	}
	second, _ := issueRequest(t, lead, 200, "GET", a+"/issues/"+out["rows"].([]any)[1].(map[string]any)["issueId"].(string), nil, "", "")
	if second["status"] != "backlog" || second["priority"] != "urgent" || second["type"] != "bug" {
		t.Fatalf("fallback issue: %v", second)
	}
	if n := countRows(t, d, `SELECT count(*) FROM audit_events WHERE action = 'issue.created' AND actor_user_id = $1`, leadID); n != 3 {
		t.Fatalf("issue.created audit %d", n)
	}
	if n := countRows(t, d, `SELECT count(*) FROM audit_events WHERE action IN ('issue.transitioned', 'label.created') AND actor_user_id = $1`, leadID); n != 2 {
		t.Fatalf("transition and label audit %d", n)
	}
	var stored string
	if err := d.Owner.QueryRow(context.Background(), `SELECT result::text FROM csv_imports`).Scan(&stored); err != nil || strings.Contains(stored, "Set up billing export") {
		t.Fatalf("record %v holds file content: %s", err, stored)
	}

	// A repeat returns the first result and creates nothing; another file under the key is 409.
	again := csvImport(t, lead, 200, imports, "lead-1", jira, fallback)
	if a1, _ := json.Marshal(again); string(a1) != func() string { b, _ := json.Marshal(out); return string(b) }() {
		t.Fatalf("replay differs: %s", a1)
	}
	if n := issues(); n != 3 {
		t.Fatalf("replay created issues: %d", n)
	}
	csvImport(t, lead, 409, imports, "lead-1", strings.Replace(jira, "Quarterly roadmap", "Other", 1), fallback)

	// A repeat lists only issues the caller can still read, with current keys (review F6).
	secret := createProjectFixture(t, owner, a, "sec", "SEC", "Security")
	third := a + "/issues/" + out["rows"].([]any)[2].(map[string]any)["issueId"].(string)
	issueRequest(t, owner, 200, "POST", third+"/move", fieldObject{"projectId": leafID(secret)}, issueTag(t, owner, third), "mv-secret")
	again = csvImport(t, lead, 200, imports, "lead-1", jira, fallback)
	if r := again["rows"].([]any); len(r) != 2 || strings.Contains(fmt.Sprint(again), "SEC-") || again["committed"] != true {
		t.Fatalf("replay after move: %v", again)
	}

	// A preview of the same file names the issues an earlier import made from its external keys, in
	// this project only (A08-4); the stored import result does not change.
	out = csvImport(t, writer, 200, preview, "", jira, fallback)
	var importedAs []string
	for _, r := range out["rows"].([]any) {
		key, _ := r.(map[string]any)["importedAs"].(string)
		importedAs = append(importedAs, key)
	}
	if !slices.Equal(importedAs, []string{"ENG-1", "ENG-2", ""}) {
		t.Fatalf("imported before: %v", importedAs)
	}
	if again = csvImport(t, lead, 200, imports, "lead-1", jira, fallback); strings.Contains(fmt.Sprint(again), "importedAs") {
		t.Fatalf("replay gained importedAs: %v", again)
	}

	// One import or preview per workspace at a time (review F3).
	held, err := d.Owner.Begin(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = held.Rollback(context.Background()) })
	if _, err := held.Exec(context.Background(), `SELECT pg_advisory_xact_lock(hashtextextended('csv-import:' || $1::text, 0))`, leafID(a)); err != nil {
		t.Fatal(err)
	}
	if p := csvImport(t, writer, 409, preview, "", jira, fallback); p["code"] != "import_in_progress" {
		t.Fatalf("busy: %v", p)
	}
	csvImport(t, lead, 409, imports, "lead-busy", jira, fallback)
	_ = held.Rollback(context.Background())
	csvImport(t, writer, 200, preview, "", jira, fallback)

	// Assignees: only assignable members by email; anyone else is the same row error.
	// (the normal assignee rule: active non-guest members who can read the project, ADR 0058).
	file := "Title,Owner\r\nMine,\"Writer@Example.test, viewer@example.test\"\r\nOutside,outsider@example.test\r\nNobody,nobody@example.test\r\nGuest,guest@example.test\r\nBad,not-an-email\r\n"
	out = csvImport(t, writer, 200, preview, "", file, map[string]string{"mapping": `{"Title":"title","Owner":"assignees"}`})
	if outcomes, errs = csvRows(t, out); outcomes[0] != "valid" || !slices.Equal(outcomes[1:], []string{"failed", "failed", "failed", "failed"}) {
		t.Fatalf("assignees: %v %v", outcomes, errs)
	}
	for i := 1; i < len(errs); i++ {
		if r, _ := json.Marshal(out["rows"].([]any)[i]); !slices.Equal(errs[i], []string{"assignees:unknown_assignee"}) || strings.Contains(string(r), "member") {
			t.Fatalf("assignee row %d reveals more: %s", i+1, r)
		}
	}

	// An unknown priority or type names the cell's value (A17-9).
	out = csvImport(t, writer, 200, preview, "", "Title,Priority,Type\r\nA,Normal,Chore\r\n", map[string]string{"mapping": `{"Title":"title","Priority":"priority","Type":"type"}`})
	if r, _ := json.Marshal(out["rows"].([]any)[0].(map[string]any)["errors"]); !strings.Contains(string(r), `{"code":"unknown_priority","field":"priority","value":"Normal"}`) ||
		!strings.Contains(string(r), `{"code":"unknown_type","field":"type","value":"Chore"}`) {
		t.Fatalf("value of unknown cells: %s", r)
	}

	// File and mapping errors.
	csvImport(t, writer, 422, preview, "", "Title\r\n", map[string]string{"preset": "jira"})
	csvImport(t, writer, 422, preview, "", jira, map[string]string{"mapping": `{"Nope":"title"}`})
	csvImport(t, writer, 422, preview, "", jira, nil)
	if p := csvImport(t, writer, 422, preview, "", "Summary\n"+strings.Repeat("x\n", 1001), map[string]string{"preset": "jira"}); p["code"] != "too_many_rows" {
		t.Fatalf("rows: %v", p)
	}
	if p := csvImport(t, writer, 413, preview, "", "Summary\n"+strings.Repeat("x", 5<<20), map[string]string{"preset": "jira"}); p["code"] != "csv_too_large" {
		t.Fatalf("size: %v", p)
	}
	body, contentType := csvForm(t, jira, fallback)
	if code, _, _ := writer.do("POST", imports, body, map[string]string{"Origin": origin, "Content-Type": contentType}); code != 400 {
		t.Fatalf("missing Idempotency-Key: %d", code)
	}

	// Linear preset: BOM, LF, one comma-separated labels column.
	out = csvImport(t, lead, 200, preview, "", csvFixture(t, "linear.csv"), map[string]string{"preset": "linear", "statusFallback": "initial"})
	if outcomes, errs = csvRows(t, out); !slices.Equal(outcomes, []string{"valid", "valid", "valid"}) {
		t.Fatalf("linear: %v %v", outcomes, errs)
	}
	if r := out["rows"].([]any)[0].(map[string]any); r["externalKey"] != "ENG-41" || fmt.Sprint(r["newLabels"]) != "[Performance Backend]" || r["status"] != "backlog" {
		t.Fatalf("linear row: %v", r)
	}
}

// Workflow conditions and validators decide whether a row's status is reachable.
func TestCSVImportWorkflowRules(t *testing.T) {
	_, owner, a, _, _ := bootServer(t, httpserver.Deps{CSVImportsPerMinute: 1000})
	lead, leadID := registerWorkspaceMember(t, owner, a, "lead@example.test", "member")
	writer, writerID := registerWorkspaceMember(t, owner, a, "writer@example.test", "member")
	project := createProjectFixture(t, owner, a, "ops", "OPS", "Operations")
	grantFixture(t, owner, project, leadID, "manager")
	grantFixture(t, owner, project, writerID, "contributor")
	statuses := []fieldObject{workflowStatus("backlog", "backlog"), workflowStatus("review", "active"), workflowStatus("done", "done")}
	flow := draftWorkflow(t, owner, a, workflowBody("backlog", statuses, []fieldObject{
		{"id": "7b1f0c2e-1c1d-4c55-9a43-4f3f6f0a0101", "name": "Review", "from": "backlog", "to": "review", "validator": fieldObject{"kind": "role", "role": "manager"}},
		{"id": "7b1f0c2e-1c1d-4c55-9a43-4f3f6f0a0102", "name": "Close", "from": "backlog", "to": "done", "condition": fieldObject{"kind": "role", "role": "owner"}},
	}))
	publishWorkflow(t, owner, flow, `"1"`, "initial", nil)
	bindWorkflow(t, owner, project, flow, 1)
	file := "Title,Status\nOne,review\nTwo,Done\nThree,backlog\n"
	mapping := map[string]string{"mapping": `{"Title":"title","Status":"status"}`}

	out := csvImport(t, writer, 200, project+"/imports/csv/preview", "", file, mapping)
	if _, errs := csvRows(t, out); !slices.Equal(errs[0], []string{"status:status_unreachable"}) || !slices.Equal(errs[1], []string{"status:status_unreachable"}) || errs[2] != nil {
		t.Fatalf("contributor: %v", errs)
	}
	out = csvImport(t, lead, 200, project+"/imports/csv/preview", "", file, mapping)
	if _, errs := csvRows(t, out); errs[0] != nil || !slices.Equal(errs[1], []string{"status:status_unreachable"}) {
		t.Fatalf("manager: %v", errs)
	}
	out = csvImport(t, owner, 200, project+"/imports/csv", "owner-1", file, mapping)
	var got []string
	for _, r := range out["rows"].([]any) {
		got = append(got, r.(map[string]any)["status"].(string))
	}
	if out["committed"] != true || !slices.Equal(got, []string{"review", "done", "backlog"}) {
		t.Fatalf("owner import: %v", out)
	}
	mapping["statusFallback"] = "initial"
	out = csvImport(t, writer, 200, project+"/imports/csv", "writer-1", file, mapping)
	got = nil
	for _, r := range out["rows"].([]any) {
		got = append(got, r.(map[string]any)["status"].(string))
	}
	if out["committed"] != true || !slices.Equal(got, []string{"backlog", "backlog", "backlog"}) {
		t.Fatalf("contributor fallback: %v", out)
	}
}

// A 1,000-row import (the limit) commits in one transaction; its duration is logged (ADR 0058).
func TestCSVImportThousandRows(t *testing.T) {
	d, owner, a, _, _ := bootServer(t, httpserver.Deps{CSVImportsPerMinute: 1000})
	project := createProjectFixture(t, owner, a, "bulk", "BULK", "Bulk")
	var file strings.Builder
	file.WriteString("Title,Status,Priority,Labels,Owner,Due\r\n")
	for i := range 1000 {
		fmt.Fprintf(&file, "Issue %d,To do,%s,\"one, two\",owner@example.com,2027-01-%02d\r\n", i, []string{"low", "high"}[i%2], i%28+1)
	}
	mapping := map[string]string{"mapping": `{"Title":"title","Status":"status","Priority":"priority","Labels":"labels","Owner":"assignees","Due":"dueDate"}`}
	// An established instance: 20,000 issues in another project, statistics current.
	{
		other := createProjectFixture(t, owner, a, "seed", "SEED", "Seed")
		if _, err := d.Owner.Exec(context.Background(), `INSERT INTO issues (workspace_id, project_id, number, title, type_key, status, priority, description)
			SELECT p.workspace_id, p.id, g, 'Seed ' || g, 'task', 'backlog', 'none', '{"type":"doc","schemaVersion":1,"content":[]}'
			FROM projects p, generate_series(1, 20000) g WHERE p.id = $1`, leafID(other)); err != nil {
			t.Fatal(err)
		}
		if _, err := d.Owner.Exec(context.Background(), `ANALYZE`); err != nil {
			t.Fatal(err)
		}
	}
	start := time.Now()
	out := csvImport(t, owner, 200, project+"/imports/csv", "big", file.String(), mapping)
	elapsed := time.Since(start)
	if out["committed"] != true || len(out["rows"].([]any)) != 1000 {
		t.Fatalf("import: committed %v", out["committed"])
	}
	if n := countRows(t, d, `SELECT count(*) FROM issues WHERE project_id = $1 AND status = 'todo'`, leafID(project)); n != 1000 {
		t.Fatalf("issues %d", n)
	}
	t.Logf("1,000-row CSV import took %s", elapsed.Round(time.Millisecond))
}

func csvExport(t *testing.T, c *client, want int, path string) ([][]string, http.Header) {
	t.Helper()
	req, _ := http.NewRequest("GET", c.srv.URL+path, nil)
	req.Header.Set("Cookie", c.cookie)
	res, err := c.srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	if res.StatusCode != want {
		t.Fatalf("GET %s: %d %s", path, res.StatusCode, raw)
	}
	if want != 200 {
		return nil, res.Header
	}
	if !bytes.Contains(raw, []byte("\r\n")) {
		t.Fatal("export lines must end with CRLF")
	}
	records, err := csv.NewReader(bytes.NewReader(raw)).ReadAll()
	if err != nil {
		t.Fatal(err)
	}
	return records, res.Header
}

func TestCSVExport(t *testing.T) {
	d, owner, a, b, ownerID := bootServer(t, httpserver.Deps{CSVImportsPerMinute: 1000})
	member, memberID := registerWorkspaceMember(t, owner, a, "member@example.test", "member")
	outsider, _ := registerWorkspaceMember(t, owner, b, "outsider@example.test", "member")
	project := createProjectFixture(t, owner, a, "eng", "ENG", "Engineering")
	secret := createProjectFixture(t, owner, a, "sec", "SEC", "Security")
	grantFixture(t, owner, project, memberID, "contributor")
	label, _ := issueRequest(t, owner, 201, "POST", a+"/labels", map[string]string{"name": "@ops"}, "", "")
	parent, _ := issueRequest(t, owner, 201, "POST", a+"/issues", map[string]any{"projectId": leafID(project), "title": "Beta parent"}, "", "p")
	issueRequest(t, owner, 201, "POST", a+"/issues", map[string]any{"projectId": leafID(project), "title": "=SUM(A1)", "parentId": parent["id"],
		"assigneeIds": []string{ownerID, memberID}, "labelIds": []any{label["id"]}, "priority": "high", "dueDate": "2027-03-01"}, "", "c")
	issueRequest(t, owner, 201, "POST", a+"/issues", map[string]any{"projectId": leafID(secret), "title": "Alpha secret"}, "", "s")
	view, _ := issueRequest(t, owner, 201, "POST", a+"/views", fieldObject{"name": "All", "scope": "workspace",
		"query": fieldObject{"sort": fieldObject{"field": "title", "direction": "desc"}}}, "", "v")
	path := a + "/views/" + view["id"].(string) + "/export.csv"

	records, headers := csvExport(t, member, 200, path)
	if strings.Join(records[0], ",") != "key,title,project,type,status,priority,assignees,labels,milestones,parent,startDate,dueDate,createdAt,updatedAt" {
		t.Fatalf("header %v", records[0])
	}
	if len(records) != 3 || records[1][0] != "ENG-1" || records[2][0] != "ENG-2" || headers.Get("X-Truncated") != "false" ||
		!strings.HasPrefix(headers.Get("Content-Type"), "text/csv") {
		t.Fatalf("member sees only readable issues in title order (desc): %v", records)
	}
	// A08-8: the file is named after the view.
	if got := headers.Get("Content-Disposition"); got != "attachment; filename=All.csv" {
		t.Fatalf("Content-Disposition %q", got)
	}
	row := records[2]
	if row[1] != "'=SUM(A1)" || row[2] != "Engineering" || row[3] != "Task" || row[4] != "Backlog" || row[5] != "high" || row[6] != "Invitee, Owner" ||
		row[7] != "'@ops" || row[9] != "ENG-1" || row[11] != "2027-03-01" || row[12] == "" {
		t.Fatalf("row %v", row)
	}
	raw := fmt.Sprint(records)
	if strings.Contains(raw, "@example") || strings.Contains(raw, "Alpha secret") {
		t.Fatalf("export leaked: %v", records)
	}
	records, _ = csvExport(t, owner, 200, path)
	if len(records) != 4 || !strings.Contains(fmt.Sprint(records), "Alpha secret") {
		t.Fatalf("owner export: %v", records)
	}
	csvExport(t, outsider, 404, path)
	csvExport(t, owner, 404, strings.Replace(path, a, b, 1))

	// The export stops at 10,000 issues and says so.
	ctx := context.Background()
	if _, err := d.Owner.Exec(ctx, `INSERT INTO issues (workspace_id, project_id, number, title, type_key, status, priority, description, creator_id)
		SELECT p.workspace_id, p.id, 100 + g, 'Bulk ' || g, 'task', 'backlog', 'none', '{"type":"doc","schemaVersion":1,"content":[]}', $2
		FROM projects p, generate_series(1, 10000) g WHERE p.id = $1`, leafID(project), ownerID); err != nil {
		t.Fatal(err)
	}
	records, headers = csvExport(t, member, 200, path)
	if len(records) != 10001 || headers.Get("X-Truncated") != "true" {
		t.Fatalf("cap: %d rows, truncated %q", len(records)-1, headers.Get("X-Truncated"))
	}
}

// V77-F4: a NUL in a header or an external key is a 422 or a row error, not a 500.
func TestCSVImportNUL(t *testing.T) {
	d, owner, a, _, _ := bootServer(t, httpserver.Deps{CSVImportsPerMinute: 1000})
	project := createProjectFixture(t, owner, a, "eng", "ENG", "Engineering")
	preview, imports := project+"/imports/csv/preview", project+"/imports/csv"
	jira := map[string]string{"preset": "jira"}
	for _, path := range []string{preview, imports} {
		if out := csvImport(t, owner, 422, path, "nul-header", "Summary,Issue\x00key\nFirst,K-1\n", jira); out["code"] != "invalid_csv" {
			t.Fatalf("NUL in a header: %v", out)
		}
	}
	for _, key := range []string{"", "nul-key"} {
		path := preview
		if key != "" {
			path = imports
		}
		out := csvImport(t, owner, 200, path, key, "Summary,Issue key\nFirst,K\x00-1\nSecond,K-2\n", jira)
		outcomes, errs := csvRows(t, out)
		if out["committed"] != false || outcomes[0] != "failed" || !slices.Equal(errs[0], []string{"externalKey:invalid_external_key"}) {
			t.Fatalf("NUL in an external key: %v", out)
		}
	}
	if n := countRows(t, d, `SELECT count(*) FROM issues WHERE project_id = $1`, leafID(project)); n != 0 {
		t.Fatalf("issues: %d", n)
	}
}

// V77-F5: each workspace has a budget of 6 CSV previews and imports a minute together;
// non-members do not use it up, and other workspaces have their own.
func TestCSVImportWorkspaceBudget(t *testing.T) {
	_, owner, a, b, _ := bootServer(t, httpserver.Deps{})
	writer, writerID := registerWorkspaceMember(t, owner, a, "writer@example.test", "member")
	outsider, _ := registerWorkspaceMember(t, owner, b, "outsider@example.test", "member")
	project := createProjectFixture(t, owner, a, "eng", "ENG", "Engineering")
	grantFixture(t, owner, project, writerID, "contributor")
	projectB := createProjectFixture(t, owner, b, "ops", "OPS", "Operations")
	preview, imports := project+"/imports/csv/preview", project+"/imports/csv"
	file, jira := "Summary\nFirst\n", map[string]string{"preset": "jira"}
	for range 3 {
		csvImport(t, outsider, 404, preview, "", file, jira)
	}
	for i := range 3 {
		csvImport(t, owner, 200, preview, "", file, jira)
		csvImport(t, writer, 200, imports, fmt.Sprint("budget-", i), file, jira)
	}
	body, contentType := csvForm(t, file, jira)
	code, out, res := writer.do("POST", preview, body, map[string]string{"Origin": origin, "Content-Type": contentType})
	if code != 429 || out["code"] != "rate_limited" || res.Header.Get("Retry-After") != "60" {
		t.Fatalf("seventh request: %d %v", code, out)
	}
	csvImport(t, owner, 429, imports, "budget-9", file, jira)
	csvImport(t, owner, 200, projectB+"/imports/csv/preview", "", file, jira)
}

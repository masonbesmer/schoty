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
	// Serial (ADR 0202): holds the import advisory lock on purpose.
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
	// A08-6: the row error names the label.
	if e := rows[0].(map[string]any)["errors"].([]any)[0].(map[string]any); e["value"] != "reports" {
		t.Fatalf("unknown_label names no label: %v", e)
	}
	// An import places a row in its status directly, however far along the workflow (ADR 0142).
	if r := rows[1].(map[string]any); r["statusFallback"] != nil || r["status"] != "active" || r["title"] != "Login page crashes on empty password" || r["key"] != nil {
		t.Fatalf("direct status row: %v", r)
	}
	if m := out["mapping"].(map[string]any); m["Summary"] != "title" || m["Issue key"] != "externalKey" || m["Assignee"] != nil || len(out["headers"].([]any)) != 20 {
		t.Fatalf("preset mapping: %v", out["mapping"])
	}
	// Without the fallback only a status the workflow does not have is refused.
	out = csvImport(t, lead, 200, preview, "", strings.Replace(jira, ",To Do,", ",Nowhere,", 1), map[string]string{"preset": "jira"})
	if _, errs = csvRows(t, out); !slices.Equal(errs[0], []string{"status:status_unreachable"}) || errs[1] != nil || errs[2] != nil {
		t.Fatalf("unknown status: %v", errs)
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
	if second["status"] != "active" || second["priority"] != "urgent" || second["type"] != "bug" {
		t.Fatalf("second issue: %v", second)
	}
	if n := countRows(t, d, `SELECT count(*) FROM audit_events WHERE action = 'issue.created' AND actor_user_id = $1`, leadID); n != 3 {
		t.Fatalf("issue.created audit %d", n)
	}
	if n := countRows(t, d, `SELECT count(*) FROM audit_events WHERE action IN ('issue.transitioned', 'label.created') AND actor_user_id = $1`, leadID); n != 4 {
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

// An import places rows in their status directly: workflow transitions, their conditions and validators do not
// apply (ADR 0142, QA A08-6); a status the workflow does not have is refused or, with the fallback, the initial one.
func TestCSVImportWorkflowRules(t *testing.T) {
	t.Parallel()
	_, owner, a, _, _ := bootServer(t, httpserver.Deps{CSVImportsPerMinute: 1000})
	_, leadID := registerWorkspaceMember(t, owner, a, "lead@example.test", "member")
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

	statusesOf := func(out map[string]any) []string {
		var got []string
		for _, r := range out["rows"].([]any) {
			got = append(got, fmt.Sprint(r.(map[string]any)["status"]))
		}
		return got
	}
	out := csvImport(t, writer, 200, project+"/imports/csv/preview", "", file, mapping)
	if _, errs := csvRows(t, out); errs[0] != nil || errs[1] != nil || errs[2] != nil {
		t.Fatalf("contributor: %v", errs)
	}
	out = csvImport(t, writer, 200, project+"/imports/csv", "writer-1", file, mapping)
	if out["committed"] != true || !slices.Equal(statusesOf(out), []string{"review", "done", "backlog"}) {
		t.Fatalf("contributor import: %v", out)
	}
	unknown := "Title,Status\nFour,Nowhere\n"
	out = csvImport(t, writer, 200, project+"/imports/csv/preview", "", unknown, mapping)
	if _, errs := csvRows(t, out); !slices.Equal(errs[0], []string{"status:status_unreachable"}) {
		t.Fatalf("unknown status: %v", errs)
	}
	mapping["statusFallback"] = "initial"
	out = csvImport(t, writer, 200, project+"/imports/csv", "writer-2", unknown, mapping)
	if out["committed"] != true || !slices.Equal(statusesOf(out), []string{"backlog"}) {
		t.Fatalf("contributor fallback: %v", out)
	}
}

// A 1,000-row import (the limit) commits in one transaction; its duration is logged (ADR 0058).
func TestCSVImportThousandRows(t *testing.T) {
	t.Parallel()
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
	t.Parallel()
	d, owner, a, b, ownerID := bootServer(t, httpserver.Deps{CSVImportsPerMinute: 1000})
	member, memberID := registerWorkspaceMember(t, owner, a, "member@example.test", "member")
	outsider, _ := registerWorkspaceMember(t, owner, b, "outsider@example.test", "member")
	project := createProjectFixture(t, owner, a, "eng", "ENG", "Engineering")
	secret := createProjectFixture(t, owner, a, "sec", "SEC", "Security")
	grantFixture(t, owner, project, memberID, "contributor")
	label, _ := issueRequest(t, owner, 201, "POST", a+"/labels", map[string]string{"name": "@ops"}, "", "")
	parent, _ := issueRequest(t, owner, 201, "POST", a+"/issues", map[string]any{"projectId": leafID(project), "title": "Beta parent"}, "", "p")
	issueRequest(t, owner, 201, "POST", a+"/issues", map[string]any{"projectId": leafID(project), "title": "=SUM(A1)", "parentId": parent["id"],
		"assigneeIds": []string{ownerID, memberID}, "labelIds": []any{label["id"]}, "priority": "high", "dueDate": "2027-03-01",
		"description": document(paragraph(richText("First paragraph.")), paragraph(richText("Second, with \"quotes\"")))}, "", "c")
	issueRequest(t, owner, 201, "POST", a+"/issues", map[string]any{"projectId": leafID(secret), "title": "Alpha secret"}, "", "s")
	view, _ := issueRequest(t, owner, 201, "POST", a+"/views", fieldObject{"name": "All", "scope": "workspace",
		"query": fieldObject{"sort": fieldObject{"field": "title", "direction": "desc"}}}, "", "v")
	path := a + "/views/" + view["id"].(string) + "/export.csv"

	records, headers := csvExport(t, member, 200, path)
	if strings.Join(records[0], ",") != "key,title,project,type,status,priority,assignees,labels,milestones,parent,startDate,dueDate,createdAt,updatedAt,description" {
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
		row[7] != "'@ops" || row[9] != "ENG-1" || row[11] != "2027-03-01" || row[12] == "" || row[14] != "First paragraph.\n\nSecond, with \"quotes\"" ||
		records[1][14] != "" {
		t.Fatalf("row %v", row)
	}
	// Assignees as emails only for workspace owners and administrators (ADR 0105, QA A08-2).
	csvExport(t, member, 403, path+"?emails=true")
	if records, _ := csvExport(t, owner, 200, path+"?emails=true"); !strings.Contains(records[3][6], "member@example.test") || !strings.Contains(records[3][6], ", ") {
		t.Fatalf("owner export with emails: %v", records[3])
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

	// ADR 0129 (A08-1, A08-2): the export imports back unchanged despite the formula guard, and a link keeps its address.
	issueRequest(t, owner, 201, "POST", a+"/issues", map[string]any{"projectId": leafID(project), "title": "-1 day",
		"description": fieldObject{"type": "doc", "schemaVersion": 1, "content": []any{
			fieldObject{"type": "bulletList", "content": []any{fieldObject{"type": "listItem", "content": []any{paragraph(richText("one"))}}}},
			paragraph(richText("See "), fieldObject{"type": "text", "text": "the docs", "marks": []any{fieldObject{"type": "link", "attrs": fieldObject{"href": "https://example.com/docs"}}}}),
		}}}, "", "g")
	records, _ = csvExport(t, owner, 200, path)
	var file bytes.Buffer
	if err := csv.NewWriter(&file).WriteAll(records); err != nil {
		t.Fatal(err)
	}
	copyTo := createProjectFixture(t, owner, a, "copy", "CPY", "Copy")
	csvImport(t, owner, 200, copyTo+"/imports/csv", "round-trip", file.String(),
		map[string]string{"mapping": `{"title":"title","description":"description","key":"externalKey"}`})
	// The copies export exactly as the originals: title and description cells, guard included.
	again, _ := csvExport(t, owner, 200, path)
	cells := func(records [][]string, copies bool) []string {
		var out []string
		for _, r := range records[1:] {
			if (r[2] == "Copy") == copies {
				out = append(out, r[1]+"|"+r[14])
			}
		}
		slices.Sort(out)
		return out
	}
	original, copied := cells(again, false), cells(again, true)
	if len(original) != 4 || !slices.Equal(original, copied) {
		t.Fatalf("round trip changed cells:\n%q\n%q", original, copied)
	}
	// Descriptions are Markdown (ADR 0142): the list and the link survive as formatting.
	if !slices.Contains(original, "'-1 day|'- one\n\nSee [the docs](<https://example.com/docs>)") {
		t.Fatalf("export cells %q", original)
	}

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

// QA P08-002, ADR 0181: a label with a comma comes back as one label, and a refused row neither announces labels
// nor hides what its custom field cell held.
func TestCSVLabelListsRoundTrip(t *testing.T) {
	t.Parallel()
	d, owner, a, _, _ := bootServer(t, httpserver.Deps{CSVImportsPerMinute: 1000})
	project := createProjectFixture(t, owner, a, "eng", "ENG", "Engineering")
	names := []string{"a, b", "a", "b", `say "hi", you`, `"quoted"`}
	for i, labels := range [][]string{{"a, b"}, {"a", "b"}, {`say "hi", you`, `"quoted"`, "a"}} {
		var ids []any
		for _, name := range labels {
			if n := countRows(t, d, `SELECT count(*) FROM labels WHERE name = $1`, name); n == 0 {
				issueRequest(t, owner, 201, "POST", a+"/labels", map[string]string{"name": name}, "", "")
			}
			var id string
			if err := d.Owner.QueryRow(t.Context(), `SELECT id FROM labels WHERE name = $1`, name).Scan(&id); err != nil {
				t.Fatal(err)
			}
			ids = append(ids, id)
		}
		issueRequest(t, owner, 201, "POST", a+"/issues", map[string]any{"projectId": leafID(project), "title": fmt.Sprint("Issue ", i), "labelIds": ids}, "", fmt.Sprint("i", i))
	}
	view, _ := issueRequest(t, owner, 201, "POST", a+"/views", fieldObject{"name": "All", "scope": "workspace",
		"query": fieldObject{"sort": fieldObject{"field": "title", "direction": "asc"}}}, "", "v")
	path := a + "/views/" + view["id"].(string) + "/export.csv"
	records, _ := csvExport(t, owner, 200, path)
	if records[1][7] != `"a, b"` || records[2][7] != "a, b" {
		t.Fatalf("exported labels %q %q", records[1][7], records[2][7])
	}
	var file bytes.Buffer
	if err := csv.NewWriter(&file).WriteAll(records); err != nil {
		t.Fatal(err)
	}
	copyTo := createProjectFixture(t, owner, a, "copy", "CPY", "Copy")
	csvImport(t, owner, 200, copyTo+"/imports/csv", "labels", file.String(), map[string]string{"mapping": `{"title":"title","labels":"labels"}`})
	again, _ := csvExport(t, owner, 200, path)
	for i := 1; i < len(again); i += 2 {
		if again[i][1] != again[i+1][1] || again[i][7] != again[i+1][7] {
			t.Fatalf("labels changed: %q %q", again[i], again[i+1])
		}
	}
	if n := countRows(t, d, `SELECT count(*) FROM labels WHERE name = ANY($1)`, names); n != len(names) || countRows(t, d, `SELECT count(*) FROM labels WHERE name IN ('say "hi"', 'you')`) != 0 {
		t.Fatalf("the import made labels: %d", n)
	}

	points := createFieldFixture(t, owner, a, fieldObject{"name": "Points", "kind": "integer", "active": true, "minimum": "0", "maximum": "100"})
	setProjectType(t, owner, project, "task", true, fieldObject{"fieldId": points, "required": false})
	out := csvImport(t, owner, 200, project+"/imports/csv/preview", "", "Title,Labels,Points\nToo many,brand new,150\nNul,b\x00d,1\n",
		map[string]string{"mapping": `{"Title":"title","Labels":"labels"}`, "fieldMapping": `{"Points":"` + points + `"}`})
	rows := out["rows"].([]any)
	first, second := rows[0].(map[string]any), rows[1].(map[string]any)
	refused := first["errors"].([]any)[0].(map[string]any)
	if refused["code"] != "invalid_value" || refused["value"] != "150" || first["newLabels"] != nil {
		t.Fatalf("a value out of range: %v", first)
	}
	if e := second["errors"].([]any); len(e) != 1 || e[0].(map[string]any)["code"] != "invalid_label" || second["newLabels"] != nil {
		t.Fatalf("NUL in a label: %v", second)
	}
}

// V77-F4: a NUL in a header or an external key is a 422 or a row error, not a 500.
func TestCSVImportNUL(t *testing.T) {
	t.Parallel()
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
	t.Parallel()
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

// ADR 0105 (QA A08-1, A08-4, A17-10): parent and milestone columns, the same-file notice, quiet initial transitions and
// importing without following the new issues.
func TestCSVImportParentsMilestonesAndFollowing(t *testing.T) {
	t.Parallel()
	d, owner, a, _, ownerID := bootServer(t, httpserver.Deps{CSVImportsPerMinute: 1000})
	alex, alexID := registerWorkspaceMember(t, owner, a, "alex@example.test", "member")
	project := createProjectFixture(t, owner, a, "eng", "ENG", "Engineering")
	grantFixture(t, owner, project, alexID, "contributor")
	existing, _ := issueRequest(t, owner, 201, "POST", a+"/issues", map[string]any{"projectId": leafID(project), "title": "Existing epic", "type": "epic"}, "", "e")
	release, _ := issueRequest(t, owner, 201, "POST", project+"/milestones", fieldObject{"name": "Release 1"}, "", "")
	issueRequest(t, owner, 201, "POST", project+"/milestones", fieldObject{"name": "Old", "state": "closed"}, "", "")
	preview, imports := project+"/imports/csv/preview", project+"/imports/csv"
	mapping := map[string]string{"mapping": `{"Title":"title","Key":"externalKey","Parent":"parent","Milestone":"milestone","Status":"status","Assignees":"assignees"}`}

	// Every way a parent or milestone can be wrong is the row's error; the rest stay valid.
	bad := "Title,Key,Parent,Milestone,Status,Assignees\n" +
		"Self,S-1,S-1,,,\n" +
		"Nowhere,S-2,NOPE-9,,,\n" +
		"Loop A,S-3,S-4,,,\n" +
		"Loop B,S-4,S-3,,,\n" +
		"Twin,S-5,,,,\n" +
		"Twin again,S-5,,,,\n" +
		"Child of twins,S-6,S-5,,,\n" +
		"Closed milestone,S-7,,old,,\n" +
		"Unknown milestone,S-8,,Nope,,\n" +
		"Other project,S-9,OPS-1,,,\n" +
		"Two errors,S-10,NOPE-2,old,,\n"
	out := csvImport(t, owner, 200, preview, "", bad, mapping)
	outcomes, errs := csvRows(t, out)
	// A closed milestone is not an error: an import places issues in any milestone (ADR 0142, QA A08-6).
	if !slices.Equal(outcomes, []string{"failed", "failed", "valid", "failed", "valid", "valid", "failed", "valid", "failed", "failed", "failed"}) ||
		!slices.Equal(errs[10], []string{"parent:unknown_parent"}) ||
		!slices.Equal(errs[0], []string{"parent:parent_cycle"}) || !slices.Equal(errs[1], []string{"parent:unknown_parent"}) ||
		!slices.Equal(errs[3], []string{"parent:parent_cycle"}) || !slices.Equal(errs[6], []string{"parent:ambiguous_parent"}) ||
		errs[7] != nil || !slices.Equal(errs[8], []string{"milestone:unknown_milestone"}) ||
		!slices.Equal(errs[9], []string{"parent:unknown_parent"}) {
		t.Fatalf("bad parents and milestones: %v %v", outcomes, errs)
	}
	if e := out["rows"].([]any)[1].(map[string]any)["errors"].([]any)[0].(map[string]any); e["value"] != "NOPE-9" {
		t.Fatalf("unknown parent names the cell: %v", e)
	}
	if out["importedAt"] != nil {
		t.Fatalf("a new file reported as imported: %v", out["importedAt"])
	}
	if n := countRows(t, d, `SELECT count(*) FROM issues WHERE project_id = $1`, leafID(project)); n != 1 {
		t.Fatalf("preview wrote %d issues", n)
	}

	// A good file: a row's parent may come later in the file or be an issue of the project (key in any case); the
	// milestone is matched in any case. The importer does not follow the issues; Alex is assigned and hears of that only.
	good := "Title,Key,Parent,Milestone,Status,Assignees\n" +
		"Child first,G-2,G-1,release 1,Done,alex@example.test\n" +
		"Epic later,G-1,eng-1,RELEASE 1,To do,\n" +
		"Plain,G-3,,,,\n"
	unfollow := map[string]string{"mapping": mapping["mapping"], "unfollow": "true"}
	out = csvImport(t, owner, 200, imports, "good-1", good, unfollow)
	if out["committed"] != true {
		t.Fatalf("import: %v", out)
	}
	var keys []string
	for _, row := range out["rows"].([]any) {
		keys = append(keys, row.(map[string]any)["key"].(string))
	}
	key := func(i int) string { return keys[i] }
	get := func(k string) map[string]any {
		issue, _ := issueRequest(t, owner, 200, "GET", a+"/issues/by-key/"+k, nil, "", "")
		return issue
	}
	child, epic, plain := get(key(0)), get(key(1)), get(key(2))
	if child["parentId"] != epic["id"] || epic["parentId"] != existing["id"] || plain["parentId"] != nil ||
		child["milestoneId"] != release["id"] || epic["milestoneId"] != release["id"] || child["status"] != "done" {
		t.Fatalf("parents and milestones: child %v epic %v plain %v", child, epic, plain)
	}
	if n := countRows(t, d, `SELECT count(*) FROM issue_unfollows WHERE user_id = $1`, ownerID); n != 3 {
		t.Fatalf("unfollow rows: %d", n)
	}
	kinds := func(user string) string {
		var got string
		if err := d.Owner.QueryRow(context.Background(), `SELECT COALESCE(string_agg(kind, ',' ORDER BY created_at, kind), '') FROM notifications WHERE recipient_id = $1`, user).Scan(&got); err != nil {
			t.Fatal(err)
		}
		return got
	}
	// The import's own move to Done notifies nobody, not even the assignee.
	if got := kinds(alexID); got != "assigned" {
		t.Fatalf("assignee notifications after the import: %q", got)
	}

	// The same file is noticed by its SHA-256 in a later preview.
	out = csvImport(t, owner, 200, preview, "", good, mapping)
	if at, _ := out["importedAt"].(string); at == "" {
		t.Fatalf("same file not noticed: %v", out["importedAt"])
	}

	// Alex comments on an unfollowed import and on one the owner follows (imported without the checkbox).
	followed := csvImport(t, owner, 200, imports, "good-2", "Title\nFollowed\n", map[string]string{"mapping": `{"Title":"title"}`})
	followedKey := followed["rows"].([]any)[0].(map[string]any)["key"].(string)
	before := kinds(ownerID)
	for i, k := range []string{key(2), followedKey} {
		issue := get(k)
		issueRequest(t, alex, 201, "POST", a+"/issues/"+issue["id"].(string)+"/comments", fieldObject{"body": document(paragraph(richText("Looked at it")))},
			fmt.Sprintf(`"%v"`, issue["version"]), fmt.Sprintf("comment-%d", i))
	}
	if got := strings.TrimPrefix(kinds(ownerID), before); got != ",commented" && got != "commented" {
		t.Fatalf("owner notifications from the comments: %q (before %q)", got, before)
	}
	// Watching an unfollowed issue still brings its comments.
	issueRequest(t, owner, 200, "PUT", a+"/issues/"+plain["id"].(string)+"/watch", nil, "", "")
	issue := get(key(2))
	issueRequest(t, alex, 201, "POST", a+"/issues/"+plain["id"].(string)+"/comments", fieldObject{"body": document(paragraph(richText("Again")))},
		fmt.Sprintf(`"%v"`, issue["version"]), "comment-3")
	if n := countRows(t, d, `SELECT count(*) FROM notifications WHERE recipient_id = $1 AND kind = 'commented' AND issue_id = $2`, ownerID, plain["id"]); n != 1 {
		t.Fatalf("watcher of an unfollowed issue: %d comment notifications", n)
	}
}

// A08-1 (ADR 0118, 0142): a description survives export and import with its formatting, with no backslashes added to
// ordinary text, and a second round trip changes nothing.
func TestCSVDescriptionRoundTrip(t *testing.T) {
	t.Parallel()
	_, owner, a, _, _ := bootServer(t, httpserver.Deps{CSVImportsPerMinute: 1000})
	from := createProjectFixture(t, owner, a, "src", "SRC", "Source")
	to := createProjectFixture(t, owner, a, "dst", "DST", "Destination")
	bold := fieldObject{"type": "text", "text": "bold", "marks": []any{fieldObject{"type": "bold"}}}
	item := func(s string) fieldObject {
		return fieldObject{"type": "listItem", "content": []any{paragraph(richText(s))}}
	}
	issueRequest(t, owner, 201, "POST", a+"/issues", map[string]any{"projectId": leafID(from), "title": "Round trip", "description": document(
		paragraph(richText(`Set my_var_name to [1,2] when a > b, see C:\temp\x and 2*3=6 -> #1 | !`), fieldObject{"type": "hardBreak"}, bold),
		fieldObject{"type": "bulletList", "content": []any{item("one"), item("two")}},
		fieldObject{"type": "codeBlock", "content": []any{richText("a_b *c*")}})}, "", "r")
	view, _ := issueRequest(t, owner, 201, "POST", a+"/views", fieldObject{"name": "All", "scope": "workspace", "query": fieldObject{}}, "", "v")
	export := func() string {
		records, _ := csvExport(t, owner, 200, a+"/views/"+view["id"].(string)+"/export.csv")
		for _, r := range records[1:] {
			if r[1] == "Round trip" {
				return r[14]
			}
		}
		t.Fatal("exported issue missing")
		return ""
	}
	want := "Set my_var_name to [1,2] when a > b, see C:\\temp\\x and 2*3=6 -> #1 | \\!\\\n**bold**\n\n- one\n- two\n\n```\na_b *c*\n```"
	if got := export(); got != want {
		t.Fatalf("export %q, want %q", got, want)
	}
	mapping := map[string]string{"mapping": `{"Title":"title","Description":"description"}`}
	for i := 1; i <= 2; i++ {
		var file bytes.Buffer
		w := csv.NewWriter(&file)
		_ = w.Write([]string{"Title", "Description"})
		_ = w.Write([]string{"Round trip", want})
		w.Flush()
		if out := csvImport(t, owner, 200, to+"/imports/csv", fmt.Sprintf("rt-%d", i), file.String(), mapping); out["committed"] != true {
			t.Fatalf("import %d: %v", i, out)
		}
	}
	records, _ := csvExport(t, owner, 200, a+"/views/"+view["id"].(string)+"/export.csv")
	copies := 0
	for _, r := range records[1:] {
		if strings.HasPrefix(r[0], "DST-") {
			copies++
			if r[14] != want {
				t.Fatalf("after import %q, want %q", r[14], want)
			}
		}
	}
	if copies != 2 {
		t.Fatalf("%d copies", copies)
	}
}

//go:build integration

package httpserver_test

import (
	"encoding/json"
	"slices"
	"testing"

	"schoty/internal/httpserver"
)

// QA A17-4: custom field values come in through CSV import and bulk edit, and saved list views keep custom field columns.
func TestCustomFieldsInCSVImportBulkEditAndViews(t *testing.T) {
	t.Parallel()
	_, owner, a, b, _ := bootServer(t, httpserver.Deps{CSVImportsPerMinute: 1000})
	writer, writerID := registerWorkspaceMember(t, owner, a, "writer@example.test", "member")
	project := createProjectFixture(t, owner, a, "eng", "ENG", "Engineering")
	grantFixture(t, owner, project, writerID, "contributor")
	const high, low = "3db91f66-ebb0-43e0-b54a-af8bd80109e4", "c8f4dc24-0fc5-4ef6-b832-90ffd6205742"
	severity := createFieldFixture(t, owner, a, fieldObject{"name": "Severity", "kind": "single-select", "active": true,
		"options": []fieldObject{{"id": high, "name": "High", "active": true}, {"id": low, "name": "Low", "active": true}}})
	estimate := createFieldFixture(t, owner, a, fieldObject{"name": "Estimate (h)", "kind": "integer", "active": true, "minimum": "0", "maximum": "100"})
	foundBy := createFieldFixture(t, owner, a, fieldObject{"name": "Found by", "kind": "short-text", "active": true})
	reviewer := createFieldFixture(t, owner, a, fieldObject{"name": "Reviewer", "kind": "user", "active": true})
	bugOnly := createFieldFixture(t, owner, a, fieldObject{"name": "Repro", "kind": "boolean", "active": true})
	unbound := createFieldFixture(t, owner, a, fieldObject{"name": "Unbound", "kind": "short-text", "active": true})
	foreign := createFieldFixture(t, owner, b, fieldObject{"name": "Foreign", "kind": "short-text", "active": true})
	bind := func(id string) fieldObject { return fieldObject{"fieldId": id, "required": false} }
	setProjectType(t, owner, project, "task", true, bind(severity), bind(estimate), bind(foundBy), bind(reviewer))
	setProjectType(t, owner, project, "bug", true, bind(severity), bind(bugOnly))

	preview, imports := project+"/imports/csv/preview", project+"/imports/csv"
	mapping := `{"Title":"title","Type":"type"}`
	fields := func(m map[string]string) string { raw, _ := json.Marshal(m); return string(raw) }
	all := fields(map[string]string{"Severity": severity, "Estimate (h)": estimate, "Found by": foundBy, "Reviewer": reviewer, "Repro": bugOnly})
	file := "Title,Type,Severity,Estimate (h),Found by,Reviewer,Repro\r\n" +
		"Good,task,high,8,QA team,writer@example.test,\r\n" +
		"Empty cells,task,,,,,\r\n" +
		"Bug,bug,Low,,,,yes\r\n" +
		"Bad values,task,Medium,eight,x,nobody@example.test,\r\n" +
		"Not applicable,task,,,,,yes\r\n"

	// Unknown, unbound and other workspaces' fields, a column mapped twice and an unknown header refuse the mapping.
	for name, m := range map[string]string{
		"unbound": fields(map[string]string{"Severity": unbound}), "foreign": fields(map[string]string{"Severity": foreign}),
		"twice": fields(map[string]string{"Title": severity}), "header": fields(map[string]string{"Nope": severity}), "json": "[]",
	} {
		if out := csvImport(t, writer, 422, preview, "", file, map[string]string{"mapping": mapping, "fieldMapping": m}); out["code"] != "invalid_mapping" {
			t.Fatalf("%s: %v", name, out)
		}
	}

	out := csvImport(t, writer, 200, preview, "", file, map[string]string{"mapping": mapping, "fieldMapping": all})
	outcomes, errs := csvRows(t, out)
	if !slices.Equal(outcomes, []string{"valid", "valid", "valid", "failed", "failed"}) {
		t.Fatalf("preview outcomes: %v %v", outcomes, errs)
	}
	bad := errs[3]
	slices.Sort(bad)
	want := []string{"customFields." + estimate + ":invalid_value", "customFields." + reviewer + ":invalid_value", "customFields." + severity + ":invalid_value"}
	slices.Sort(want)
	if !slices.Equal(bad, want) {
		t.Fatalf("bad values: %v, want %v", bad, want)
	}
	if !slices.Equal(errs[4], []string{"customFields." + bugOnly + ":not_applicable"}) {
		t.Fatalf("not applicable: %v", errs[4])
	}
	if fm := out["fieldMapping"].(map[string]any); fm["Severity"] != severity || len(fm) != 5 {
		t.Fatalf("field mapping echo: %v", fm)
	}

	// The import of the readable rows sets the values as a person's create does.
	good := "Title,Type,Severity,Estimate (h),Found by,Reviewer,Repro\r\n" +
		"Good,task,high,8,QA team,writer@example.test,\r\n" +
		"Bug,bug,Low,,,,yes\r\n"
	out = csvImport(t, writer, 200, imports, "fields", good, map[string]string{"mapping": mapping, "fieldMapping": all})
	if out["committed"] != true {
		t.Fatalf("import: %v", out)
	}
	rows := out["rows"].([]any)
	issue := func(i int) map[string]any {
		row, _ := issueRequest(t, writer, 200, "GET", a+"/issues/"+rows[i].(map[string]any)["issueId"].(string), nil, "", "")
		return row
	}
	first, second := issue(0), issue(1)
	if issueField(first, severity)["ids"].([]any)[0] != high || issueField(first, estimate)["integer"] != float64(8) ||
		issueField(first, foundBy)["text"] != "QA team" || issueField(first, reviewer)["ids"].([]any)[0] != writerID {
		t.Fatalf("imported values: %v", first["customFields"])
	}
	if issueField(second, severity)["ids"].([]any)[0] != low || issueField(second, bugOnly)["boolean"] != true {
		t.Fatalf("imported bug values: %v", second["customFields"])
	}

	// A single-select field sorts in the order of its options (High before Low).
	for direction, want := range map[string][]any{"asc": {first["id"], second["id"]}, "desc": {second["id"], first["id"]}} {
		page, _ := issueRequest(t, writer, 200, "POST", a+"/issues/query", map[string]any{
			"filter": map[string]any{"kind": "project", "id": leafID(project)},
			"sort":   map[string]any{"field": "custom-field", "fieldId": severity, "direction": direction}}, "", "")
		var got []any
		for _, item := range page["items"].([]any) {
			got = append(got, item.(map[string]any)["id"])
		}
		if !slices.Equal(got, want) {
			t.Fatalf("sort %s: %v, want %v", direction, got, want)
		}
	}

	// Bulk edit sets and clears a field on every issue through the single-issue rules.
	item := func(row map[string]any) map[string]any {
		return map[string]any{"id": row["id"], "version": row["version"]}
	}
	bulk := a + "/issues/bulk"
	body, _ := issueRequest(t, writer, 200, "POST", bulk, map[string]any{"items": []any{item(first), item(second)},
		"changes": map[string]any{"customFields": []any{map[string]any{"fieldId": severity, "value": map[string]any{"ids": []string{low}}}}}}, "", "bulk-set")
	results := bulkResults(t, body)
	for _, row := range []map[string]any{first, second} {
		got := results[row["id"].(string)]
		if got["outcome"] != "updated" || issueField(got["issue"].(map[string]any), severity)["ids"].([]any)[0] != low {
			t.Fatalf("bulk set: %v", got)
		}
	}
	first, second = issue(0), issue(1)
	// Estimate applies to tasks only: the bug fails with not_applicable and keeps its values; the task is cleared.
	body, _ = issueRequest(t, writer, 200, "POST", bulk, map[string]any{"items": []any{item(first), item(second)},
		"changes": map[string]any{"customFields": []any{map[string]any{"fieldId": estimate, "value": map[string]any{"integer": 3}}}}}, "", "bulk-type")
	results = bulkResults(t, body)
	if results[first["id"].(string)]["outcome"] != "updated" || results[second["id"].(string)]["outcome"] != "failed" {
		t.Fatalf("bulk per type: %v", results)
	}
	first = issue(0)
	body, _ = issueRequest(t, writer, 200, "POST", bulk, map[string]any{"items": []any{item(first)},
		"changes": map[string]any{"customFields": []any{map[string]any{"fieldId": foundBy}}}}, "", "bulk-clear")
	if got := bulkResults(t, body)[first["id"].(string)]; got["outcome"] != "updated" || issueField(got["issue"].(map[string]any), foundBy) != nil ||
		issueField(got["issue"].(map[string]any), estimate)["integer"] != float64(3) {
		t.Fatalf("bulk clear: %v", got)
	}
	issueRequest(t, writer, 422, "POST", bulk, map[string]any{"items": []any{item(issue(0))}, "changes": map[string]any{"customFields": []any{}}}, "", "bulk-empty")

	// A saved list view keeps its custom field columns; unknown, unbound and foreign fields are refused.
	views := a + "/views"
	display := func(ids ...string) map[string]any {
		return map[string]any{"layout": "list", "grouping": "none", "columns": []string{}, "fieldColumns": ids}
	}
	view, _ := issueRequest(t, writer, 201, "POST", views, map[string]any{"name": "Columns", "scope": "personal", "query": map[string]any{}, "display": display(severity, estimate)}, "", "view")
	got, _ := issueRequest(t, writer, 200, "GET", views+"/"+view["id"].(string), nil, "", "")
	if cols := got["display"].(map[string]any)["fieldColumns"].([]any); len(cols) != 2 || cols[0] != severity || cols[1] != estimate {
		t.Fatalf("field columns: %v", got["display"])
	}
	for name, ids := range map[string][]string{"unbound": {unbound}, "foreign": {foreign}, "repeated": {severity, severity}} {
		issueRequest(t, writer, 422, "POST", views, map[string]any{"name": name, "scope": "personal", "query": map[string]any{}, "display": display(ids...)}, "", "view-"+name)
	}
}

//go:build integration

package httpserver_test

import (
	"net/url"
	"slices"
	"strings"
	"testing"
)

type fieldObject = map[string]any

func createFieldFixture(t *testing.T, actor *client, workspace string, def fieldObject) string {
	t.Helper()
	row, _ := issueRequest(t, actor, 201, "POST", workspace+"/fields", def, "", "")
	return row["id"].(string)
}

func setProjectType(t *testing.T, owner *client, project, kind string, active bool, fields ...fieldObject) {
	t.Helper()
	if fields == nil {
		fields = []fieldObject{}
	}
	issueRequest(t, owner, 200, "PUT", project+"/issue-types/"+kind,
		fieldObject{"active": active, "fields": fields}, workspaceVersion(t, owner, project), "")
}

func issueField(row map[string]any, id string) map[string]any {
	for _, value := range row["customFields"].([]any) {
		field := value.(map[string]any)
		if field["fieldId"] == id {
			return field["value"].(map[string]any)
		}
	}
	return nil
}

func filterIssueFixture(t *testing.T, actor *client, workspace, project, field, op, value string, expected int) []string {
	t.Helper()
	query := url.Values{"projectId": {project}, "fieldId": {field}, "fieldOperator": {op}, "fieldValue": {value}, "limit": {"1"}}
	var ids []string
	for i := 0; i < 5; i++ {
		page, _ := issueRequest(t, actor, expected, "GET", workspace+"/issues?"+query.Encode(), nil, "", "")
		if expected != 200 {
			return nil
		}
		for _, raw := range page["items"].([]any) {
			ids = append(ids, raw.(map[string]any)["id"].(string))
		}
		cursor, ok := page["nextCursor"].(string)
		if !ok {
			return ids
		}
		query.Set("cursor", cursor)
	}
	t.Fatal("filter pagination did not terminate")
	return nil
}

func TestTypedCustomFieldsValidationAndBindings(t *testing.T) {
	_, owner, workspace, otherWorkspace, ownerID := bootMembershipServer(t)
	member, memberID := registerWorkspaceMember(t, owner, workspace, "member@example.test", "member")
	_, outsiderID := registerWorkspaceMember(t, owner, otherWorkspace, "outsider@example.test", "member")
	project := createProjectFixture(t, owner, workspace, "engineering", "ENG", "Engineering")
	grantFixture(t, owner, project, memberID, "contributor")
	dest := createProjectFixture(t, owner, workspace, "product", "PROD", "Product")
	catalog, _ := issueRequest(t, member, 200, "GET", workspace+"/issue-types", nil, "", "")
	if len(catalog["items"].([]any)) != 4 {
		t.Fatal("expected four templates in new workspace")
	}
	typeInput := fieldObject{"key": "incident", "settings": fieldObject{"name": "Incident", "icon": "alert"}}
	issueRequest(t, member, 403, "POST", workspace+"/issue-types", typeInput, "", "")
	issueRequest(t, owner, 201, "POST", workspace+"/issue-types", typeInput, "", "")
	issueRequest(t, owner, 409, "POST", workspace+"/issue-types", typeInput, "", "")
	// Names are unique in any letter case too: pickers show only the name (A07-7).
	if out, _ := issueRequest(t, owner, 409, "POST", workspace+"/issue-types", fieldObject{"key": "incident2", "settings": fieldObject{"name": "INCIDENT", "icon": "alert"}}, "", ""); out["code"] != "name_taken" {
		t.Fatalf("duplicate type name: %v", out)
	}
	twins := fieldObject{"name": "Twins", "kind": "single-select", "active": true, "options": []fieldObject{
		{"id": "0193a4f8-0000-7000-8000-000000000001", "name": "S1", "active": true}, {"id": "0193a4f8-0000-7000-8000-000000000002", "name": "s1", "active": true}}}
	if out, _ := issueRequest(t, owner, 422, "POST", workspace+"/fields", twins, "", ""); out["code"] != "invalid_definition" || !strings.Contains(out["title"].(string), "Two choices") {
		t.Fatalf("duplicate choice names: %v", out)
	}
	if out, _ := issueRequest(t, owner, 422, "POST", workspace+"/fields", fieldObject{"name": "Bounded", "kind": "integer", "active": true, "minimum": "abc"}, "", ""); !strings.Contains(out["title"].(string), "Minimum must be a whole number") {
		t.Fatalf("bound message: %v", out)
	}
	issueRequest(t, owner, 200, "PUT", workspace+"/issue-types/task", fieldObject{"name": "Work item", "icon": "task"}, `"1"`, "")

	pointsDef := fieldObject{"name": "Points", "kind": "integer", "active": true, "minimum": "1", "maximum": "10"}
	issueRequest(t, member, 403, "POST", workspace+"/fields", pointsDef, "", "")
	issueRequest(t, owner, 422, "POST", workspace+"/fields", fieldObject{"name": "Invalid", "kind": "integer", "active": true, "maxLength": 2}, "", "")
	points := createFieldFixture(t, owner, workspace, pointsDef)
	reviewer := createFieldFixture(t, owner, workspace, fieldObject{"name": "Reviewer", "kind": "user", "active": true})
	foreign := createFieldFixture(t, owner, otherWorkspace, pointsDef)
	issueRequest(t, owner, 404, "GET", otherWorkspace+"/fields/"+points, nil, "", "")
	tag := workspaceVersion(t, owner, project)
	baseBinding := fieldObject{"fieldId": points, "required": true}
	issueRequest(t, member, 403, "PUT", project+"/issue-types/incident", fieldObject{"active": true, "fields": []fieldObject{baseBinding}}, tag, "")
	issueRequest(t, owner, 422, "PUT", project+"/issue-types/incident", fieldObject{"active": true, "fields": []fieldObject{{"fieldId": foreign, "required": false}}}, tag, "")
	if workspaceVersion(t, owner, project) != tag {
		t.Fatal("failed type binding changed the project version")
	}
	setProjectType(t, owner, project, "incident", true, baseBinding, fieldObject{"fieldId": reviewer, "required": false,
		"default": fieldObject{"ids": []string{ownerID}}})
	// A request without a fields list changes only active and keeps every binding (A07-1).
	kept, _ := issueRequest(t, owner, 200, "PUT", project+"/issue-types/incident", fieldObject{"active": true}, workspaceVersion(t, owner, project), "")
	if bound := kept["fields"].([]any); len(bound) != 2 || bound[0].(map[string]any)["required"] != true && bound[1].(map[string]any)["required"] != true {
		t.Fatalf("a left-out fields list changed the bindings: %v", kept["fields"])
	}
	config, res := issueRequest(t, member, 200, "GET", project+"/issue-types", nil, "", "")
	if len(config["items"].([]any)) != 5 || res.Header.Get("ETag") != workspaceVersion(t, owner, project) {
		t.Fatal("project type configuration lacks readable types or the current project ETag")
	}
	newIssue := func(kind, key string, values ...fieldObject) fieldObject {
		input := fieldObject{"projectId": leafID(project), "type": kind, "title": key}
		if len(values) > 0 {
			input["customFields"] = values
		}
		return input
	}
	pointValue := func(n any) fieldObject { return fieldObject{"fieldId": points, "value": fieldObject{"integer": n}} }
	fieldID := func(id string, value any) fieldObject { return fieldObject{"fieldId": id, "value": value} }
	path := workspace + "/issues"
	issueRequest(t, member, 422, "POST", path, newIssue("incident", "missing"), "", "missing")
	issueRequest(t, member, 422, "POST", path, newIssue("incident", "bounds", pointValue(11)), "", "bounds")
	issueRequest(t, member, 422, "POST", path, newIssue("incident", "wrong", fieldID(points, fieldObject{"text": "5"})), "", "wrong")
	issueRequest(t, member, 422, "POST", path, newIssue("incident", "foreign", pointValue(5), fieldID(reviewer, fieldObject{"ids": []string{outsiderID}})), "", "foreign")
	issueRequest(t, member, 422, "POST", path, newIssue("task", "unbound", pointValue(5)), "", "unbound")
	issue, res := issueRequest(t, member, 201, "POST", path, newIssue("incident", "valid", pointValue(5)), "", "valid")
	if issue["number"] != float64(1) || issueField(issue, points)["integer"] != float64(5) ||
		!slices.Equal(issueField(issue, reviewer)["ids"].([]any), []any{ownerID}) {
		t.Fatalf("unexpected issue values or number: %v", issue)
	}
	resource := path + "/" + issue["id"].(string)
	issueRequest(t, member, 422, "PATCH", resource, fieldObject{"customFields": []fieldObject{{"fieldId": points}}}, res.Header.Get("ETag"), "")
	issueRequest(t, owner, 422, "POST", resource+"/move", fieldObject{"projectId": leafID(dest)}, `"1"`, "unbound-type")
	setProjectType(t, owner, dest, "incident", true, baseBinding)
	issueRequest(t, owner, 422, "POST", resource+"/move", fieldObject{"projectId": leafID(dest)}, `"1"`, "inapplicable-field")
	moved, _ := issueRequest(t, owner, 200, "POST", resource+"/move", fieldObject{"projectId": leafID(dest),
		"customFields": []fieldObject{{"fieldId": reviewer}}}, `"1"`, "move")
	if moved["id"] != issue["id"] || issueField(moved, reviewer) != nil || issueField(moved, points)["integer"] != float64(5) {
		t.Fatalf("move did not preserve applicable fields and clear the explicit replacement: %v", moved)
	}
	setProjectType(t, owner, project, "incident", false, baseBinding)
	issueRequest(t, member, 422, "POST", path, newIssue("incident", "disabled", pointValue(5)), "", "disabled")
}

func TestTypedCustomFieldsFilteringAndDeactivation(t *testing.T) {
	d, owner, workspace, otherWorkspace, ownerID := bootMembershipServer(t)
	member, memberID := registerWorkspaceMember(t, owner, workspace, "viewer@example.test", "member")
	project := createProjectFixture(t, owner, workspace, "engineering", "ENG", "Engineering")
	private := createProjectFixture(t, owner, workspace, "private", "PRV", "Private")
	grantFixture(t, owner, project, memberID, "viewer")
	const retired = "c8f4dc24-0fc5-4ef6-b832-90ffd6205742"
	const active = "3db91f66-ebb0-43e0-b54a-af8bd80109e4"
	option := func(id, name string, enabled bool) fieldObject {
		return fieldObject{"id": id, "name": name, "active": enabled}
	}
	choiceDef := fieldObject{"name": "Platforms", "kind": "multi-select", "active": true,
		"options": []fieldObject{option(retired, "Old", true), option(active, "New", true)}}
	choice := createFieldFixture(t, owner, workspace, choiceDef)
	cost := createFieldFixture(t, owner, workspace, fieldObject{"name": "Cost", "kind": "decimal", "active": true})
	datetime := createFieldFixture(t, owner, workspace, fieldObject{"name": "Release", "kind": "datetime", "active": true})
	foreign := createFieldFixture(t, owner, otherWorkspace, fieldObject{"name": "Foreign", "kind": "integer", "active": true})
	people := createFieldFixture(t, owner, workspace, fieldObject{"name": "People", "kind": "multi-user", "active": true})
	bind := func(id string) fieldObject { return fieldObject{"fieldId": id, "required": false} }
	setProjectType(t, owner, project, "task", true, bind(choice), bind(cost), bind(datetime), bind(people))
	setProjectType(t, owner, private, "task", true, bind(choice))
	create := func(project, key, optionID, decimal, instant string) string {
		t.Helper()
		values := []fieldObject{{"fieldId": choice, "value": fieldObject{"ids": []string{optionID}}}}
		if decimal != "" {
			values = append(values, fieldObject{"fieldId": cost, "value": fieldObject{"decimal": decimal}},
				fieldObject{"fieldId": datetime, "value": fieldObject{"dateTime": instant}},
				fieldObject{"fieldId": people, "value": fieldObject{"ids": []string{memberID, ownerID}}})
		}
		issue, _ := issueRequest(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(project),
			"title": key, "customFields": values}, "", key)
		return issue["id"].(string)
	}
	first := create(project, "first", retired, "2.00", "2026-11-30T12:00:00Z")
	second := create(project, "second", active, "10.25", "2026-11-30T06:00:00.100000-06:00")
	create(private, "secret", retired, "", "")
	assertFilter := func(field, op, value string, expected ...string) {
		t.Helper()
		if got := filterIssueFixture(t, member, workspace, leafID(project), field, op, value, 200); !slices.Equal(got, expected) {
			t.Fatalf("filtered issue IDs %v, want %v", got, expected)
		}
	}
	assertFilter(choice, "contains", retired, first)
	assertFilter(cost, "eq", "2.000", first)
	assertFilter(cost, "gt", "9", second)
	assertFilter(datetime, "gt", "2026-11-30T12:00:00Z", second)
	assertFilter(people, "contains", memberID, first, second)
	filterIssueFixture(t, member, workspace, leafID(project), choice, "eq", retired, 422)
	filterIssueFixture(t, member, workspace, leafID(project), foreign, "eq", "4", 404)
	filterIssueFixture(t, member, workspace, leafID(private), choice, "contains", retired, 404)

	fieldRoute := workspace + "/fields/" + choice
	// Removing an existing option ID is rejected. Deactivation leaves old values intact.
	issueRequest(t, owner, 422, "PUT", fieldRoute, fieldObject{"definition": fieldObject{"name": "Platforms", "kind": "multi-select",
		"active": true, "options": []fieldObject{option(active, "New", true)}}}, `"1"`, "")
	choiceDef["options"] = []fieldObject{option(retired, "Old", false), option(active, "New", true)}
	issueRequest(t, owner, 200, "PUT", fieldRoute, fieldObject{"definition": choiceDef}, `"1"`, "")
	issueRequest(t, owner, 412, "PUT", fieldRoute, fieldObject{"definition": choiceDef}, `"1"`, "")
	assertFilter(choice, "contains", retired, first)
	issueRequest(t, owner, 422, "PATCH", workspace+"/issues/"+second, fieldObject{"customFields": []fieldObject{
		{"fieldId": choice, "value": fieldObject{"ids": []string{retired}}}}}, `"1"`, "")
	issueRequest(t, owner, 200, "PATCH", workspace+"/issues/"+first, fieldObject{"customFields": []fieldObject{
		{"fieldId": choice, "value": fieldObject{"ids": []string{retired, active}}}}}, `"1"`, "")

	choiceDef["active"] = false
	issueRequest(t, owner, 200, "PUT", fieldRoute, fieldObject{"definition": choiceDef}, `"2"`, "")
	filterIssueFixture(t, member, workspace, leafID(project), choice, "contains", retired, 404)
	row, _ := issueRequest(t, member, 200, "GET", workspace+"/issues/"+first, nil, "", "")
	if issueField(row, choice) == nil {
		t.Fatal("deactivating a field deleted historical data")
	}
	issueRequest(t, owner, 422, "PATCH", workspace+"/issues/"+first, fieldObject{"customFields": []fieldObject{
		{"fieldId": choice, "value": fieldObject{"ids": []string{active}}}}}, `"2"`, "")
	if _, err := d.Owner.Exec(t.Context(), "UPDATE users SET status = 'disabled' WHERE id = $1", memberID); err != nil {
		t.Fatal(err)
	}
	row, _ = issueRequest(t, owner, 200, "GET", workspace+"/issues/"+first, nil, "", "")
	if got := issueField(row, people)["ids"].([]any); !slices.Equal(got, []any{ownerID}) {
		t.Fatalf("disabled nested user still visible: %v", got)
	}
	if got := filterIssueFixture(t, owner, workspace, leafID(project), people, "contains", memberID, 200); len(got) > 0 {
		t.Fatal("disabled nested user was filterable")
	}
}

func TestCustomFieldMigrationPreviewAndMappings(t *testing.T) {
	d, owner, workspace, _, _ := bootMembershipServer(t)
	project := createProjectFixture(t, owner, workspace, "engineering", "ENG", "Engineering")
	scoreDef := fieldObject{"name": "Score", "kind": "integer", "active": true}
	field := createFieldFixture(t, owner, workspace, scoreDef)
	setProjectType(t, owner, project, "task", true, fieldObject{"fieldId": field, "required": true, "default": fieldObject{"integer": 20}})
	row, _ := issueRequest(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(project), "title": "Scored"}, "", "score")
	id := row["id"].(string)
	other, _ := issueRequest(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(project),
		"title": "Second scored issue"}, "", "score-2")
	otherID := other["id"].(string)
	issueRoute, fieldRoute := workspace+"/issues/"+id, workspace+"/fields/"+field
	proposal := fieldObject{"name": "Score", "kind": "short-text", "active": true}
	preview, _ := issueRequest(t, owner, 200, "POST", fieldRoute+"/preview", proposal, `"1"`, "")
	if !slices.Equal(preview["issueIds"].([]any), []any{id, otherID}) || len(preview["incompatibleDefaults"].([]any)) != 1 {
		t.Fatalf("unexpected migration impact: %v", preview)
	}
	issueRequest(t, owner, 409, "PUT", fieldRoute, fieldObject{"definition": proposal}, `"1"`, "")
	issueRequest(t, owner, 422, "PUT", fieldRoute, fieldObject{"definition": proposal, "previewToken": preview["previewToken"]}, `"1"`, "")
	setProjectType(t, owner, project, "task", true, fieldObject{"fieldId": field, "required": true, "default": fieldObject{"integer": 25}})
	plan, _ := issueRequest(t, owner, 200, "POST", fieldRoute+"/preview", proposal, `"1"`, "")
	mapping := []fieldObject{{"issueId": id, "value": fieldObject{"text": "20"}}, {"issueId": otherID, "value": fieldObject{"text": "20"}}}
	defaultMapping := []fieldObject{{"projectId": leafID(project), "type": "task", "value": fieldObject{"text": "Twenty-five"}}}
	issueRequest(t, owner, 409, "PUT", fieldRoute, fieldObject{"definition": proposal, "previewToken": preview["previewToken"],
		"mappings": mapping, "defaultMappings": defaultMapping}, `"1"`, "")
	issueRequest(t, owner, 200, "PATCH", issueRoute, fieldObject{"title": "Scored and edited"}, `"1"`, "")
	issueRequest(t, owner, 409, "PUT", fieldRoute, fieldObject{"definition": proposal, "previewToken": plan["previewToken"], "mappings": mapping}, `"1"`, "")
	plan, _ = issueRequest(t, owner, 200, "POST", fieldRoute+"/preview", proposal, `"1"`, "")
	update := fieldObject{"definition": proposal, "previewToken": plan["previewToken"], "defaultMappings": defaultMapping}
	issueRequest(t, owner, 422, "PUT", fieldRoute, update, `"1"`, "")
	update["mappings"] = []fieldObject{mapping[0], {"issueId": otherID}}
	issueRequest(t, owner, 422, "PUT", fieldRoute, update, `"1"`, "")
	update["mappings"] = []fieldObject{mapping[0], {"issueId": otherID, "value": fieldObject{"integer": 21}}}
	issueRequest(t, owner, 422, "PUT", fieldRoute, update, `"1"`, "")
	unchanged, _ := issueRequest(t, owner, 200, "GET", issueRoute, nil, "", "")
	if issueField(unchanged, field)["integer"] != float64(20) || unchanged["version"] != float64(2) {
		t.Fatal("failed migration altered an issue")
	}
	update["mappings"] = mapping
	updated, res := issueRequest(t, owner, 200, "PUT", fieldRoute, update, `"1"`, "")
	if res.Header.Get("ETag") != `"2"` || updated["definition"].(map[string]any)["kind"] != "short-text" {
		t.Fatal("definition did not advance with migration")
	}
	migrated, _ := issueRequest(t, owner, 200, "GET", issueRoute, nil, "", "")
	if issueField(migrated, field)["text"] != "20" || migrated["version"] != float64(3) {
		t.Fatalf("issue migration did not apply atomically: %v", migrated)
	}
	if got := filterIssueFixture(t, owner, workspace, leafID(project), field, "contains", "2", 200); !slices.Equal(got, []string{id, otherID}) {
		t.Fatalf("expected both migrated values to be filterable: %v", got)
	}
	defaulted, _ := issueRequest(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(project),
		"title": "Illustrate default"}, "", "mapped-default")
	if issueField(defaulted, field)["text"] != "Twenty-five" {
		t.Fatal("binding default did not migrate with issue values")
	}
	var events int
	if err := d.Owner.QueryRow(t.Context(), `SELECT count(*) FROM outbox_events
		WHERE resource_id = $1 AND resource_type = 'issue' AND version = 3`, id).Scan(&events); err != nil || events != 1 {
		t.Fatalf("migration did not emit exactly one issue event: %d (%v)", events, err)
	}
}

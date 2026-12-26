//go:build integration

package httpserver_test

import (
	"testing"

	"schoty/internal/attachment"
	"schoty/internal/httpserver"
)

// A project's default assignee gets the issues whose request and template name nobody (ADR 0204).
func TestProjectDefaultAssignee(t *testing.T) {
	t.Parallel()
	d, owner, a, b, ownerID := bootServer(t, httpserver.Deps{})
	member, memberID := registerWorkspaceMember(t, owner, a, "member@example.test", "member")
	_, guestID := registerWorkspaceMember(t, owner, a, "guest@example.test", "guest")
	_, strangerID := registerWorkspaceMember(t, owner, a, "stranger@example.test", "member")
	outsider, outsiderID := registerWorkspaceMember(t, owner, b, "outsider@example.test", "member")
	project := createProjectFixture(t, owner, a, "engineering", "ENG", "Engineering")
	second := createProjectFixture(t, owner, a, "product", "PROD", "Product")
	grant := grantFixture(t, owner, project, memberID, "contributor")
	grantFixture(t, owner, project, guestID, "viewer")
	tag := func(path string) string { return workspacePrecondition(workspaceVersion(t, owner, path))["If-Match"] }

	issues, n := a+"/issues", 0
	create := func(who *client, project string, extra fieldObject) []any {
		t.Helper()
		n++
		body := fieldObject{"projectId": leafID(project), "title": "New"}
		for k, v := range extra {
			body[k] = v
		}
		row, _ := issueRequest(t, who, 201, "POST", issues, body, "", "default-"+string(rune('a'+n)))
		return row["assigneeIds"].([]any)
	}
	is := func(got []any, want ...string) {
		t.Helper()
		if len(got) != len(want) || len(want) == 1 && got[0] != want[0] {
			t.Fatalf("assignees %v, want %v", got, want)
		}
	}
	is(create(owner, project, nil))

	// Managers set it, with the version they read, to someone who can be assigned in the project.
	set := fieldObject{"defaultAssigneeId": memberID}
	issueRequest(t, member, 403, "PATCH", project, set, tag(project), "")
	issueRequest(t, outsider, 404, "PATCH", project, set, `"1"`, "")
	issueRequest(t, owner, 428, "PATCH", project, set, "", "")
	for _, id := range []string{guestID, strangerID, outsiderID, "00000000-0000-4000-8000-000000000001"} {
		refused, _ := issueRequest(t, owner, 422, "PATCH", project, fieldObject{"defaultAssigneeId": id}, tag(project), "")
		if field := refused["fieldErrors"].([]any)[0].(map[string]any); field["field"] != "defaultAssigneeId" {
			t.Fatalf("refusal: %v", refused)
		}
	}
	saved, _ := issueRequest(t, owner, 200, "PATCH", project, set, tag(project), "")
	if saved["defaultAssigneeId"] != memberID {
		t.Fatalf("saved: %v", saved)
	}
	// A change of something else keeps it, and saving what is there changes nothing.
	saved, _ = issueRequest(t, owner, 200, "PATCH", project, fieldObject{"name": "Platform"}, tag(project), "")
	again, _ := issueRequest(t, owner, 200, "PATCH", project, set, tag(project), "")
	if saved["defaultAssigneeId"] != memberID || again["version"] != saved["version"] {
		t.Fatalf("kept: %v, then %v", saved, again)
	}
	if n := count(t, d, `SELECT count(*) FROM audit_events WHERE action = 'project.updated' AND details->'defaultAssignee'->>'to' = $1`, memberID); n != 1 {
		t.Fatalf("%d audit events name the default assignee", n)
	}

	// Nobody named: the default assignee, who hears of it. Somebody or an empty list wins; other projects are not affected.
	is(create(owner, project, nil), memberID)
	inbox, _ := issueRequest(t, member, 200, "GET", a+"/notifications", nil, "", "")
	if items := inbox["items"].([]any); len(items) != 1 || items[0].(map[string]any)["kind"] != "assigned" {
		t.Fatalf("notifications: %v", inbox)
	}
	is(create(owner, project, fieldObject{"assigneeIds": []string{ownerID}}), ownerID)
	is(create(owner, project, fieldObject{"assigneeIds": []string{}}))
	is(create(owner, second, nil))
	// A template's people win; a template without people leaves it to the default.
	named, _ := issueRequest(t, owner, 201, "POST", project+"/templates", fieldObject{"name": "Named", "type": "task", "assigneeIds": []string{ownerID}}, "", "")
	plain, _ := issueRequest(t, owner, 201, "POST", project+"/templates", fieldObject{"name": "Plain", "type": "task"}, "", "")
	is(create(owner, project, fieldObject{"templateId": named["id"]}), ownerID)
	is(create(owner, project, fieldObject{"templateId": plain["id"]}), memberID)

	// Someone who lost access gets nothing, and issues are still made. The setting can stay while other settings change.
	revokeGrantFixture(t, owner, project, grant)
	is(create(owner, project, nil))
	issueRequest(t, owner, 200, "PATCH", project, fieldObject{"name": "Engineering", "defaultAssigneeId": memberID}, tag(project), "")
	// A visibility changed together with it counts.
	issueRequest(t, owner, 200, "PATCH", second, fieldObject{"visibility": "workspace", "defaultAssigneeId": strangerID}, tag(second), "")
	is(create(owner, second, nil), strangerID)

	// Null clears it, and so does the end of the membership.
	cleared, _ := issueRequest(t, owner, 200, "PATCH", project, fieldObject{"defaultAssigneeId": nil}, tag(project), "")
	if _, ok := cleared["defaultAssigneeId"]; ok {
		t.Fatalf("cleared: %v", cleared)
	}
	workspaceRequest(t, owner, 204, "DELETE", a+"/members/"+strangerID, nil, workspacePrecondition(workspaceVersion(t, owner, a)))
	left, _ := issueRequest(t, owner, 200, "GET", second, nil, "", "")
	if _, ok := left["defaultAssigneeId"]; ok {
		t.Fatalf("after the member left: %v", left)
	}
	is(create(owner, second, nil))
}

// An archive keeps a person as default assignee; a service identity, which gets no access from an import, is left out.
func TestDefaultAssigneeImport(t *testing.T) {
	t.Parallel()
	storage, err := attachment.Open(t.TempDir(), 1<<20, 8<<20)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = storage.Close() })
	_, owner, a, _, ownerID := bootServer(t, httpserver.Deps{Attachments: storage})
	person := createProjectFixture(t, owner, a, "people", "PPL", "People")
	service := createProjectFixture(t, owner, a, "robots", "BOT", "Robots")
	bot, _ := issueRequest(t, owner, 201, "POST", a+"/service-identities", fieldObject{"name": "Robot"}, "", "")
	grantFixture(t, owner, service, bot["id"].(string), "contributor")
	issueRequest(t, owner, 200, "PATCH", person, fieldObject{"defaultAssigneeId": ownerID}, workspacePrecondition(workspaceVersion(t, owner, person))["If-Match"], "")
	issueRequest(t, owner, 200, "PATCH", service, fieldObject{"defaultAssigneeId": bot["id"]}, workspacePrecondition(workspaceVersion(t, owner, service))["If-Match"], "")
	code, archive := rawRequest(t, owner, "GET", a+"/export?format=archive", "", nil)
	if code != 200 {
		t.Fatalf("export: %d %s", code, archive)
	}
	code, body := rawRequest(t, owner, "POST", "/api/v4/workspaces/import?slug=imported&name=Imported", "application/zip", archive)
	if code != 201 {
		t.Fatalf("import: %d %s", code, body)
	}
	var result struct {
		Workspace struct{ ID string } `json:"workspace"`
	}
	mustDecode(t, body, &result)
	projects, _ := issueRequest(t, owner, 200, "GET", "/api/v4/workspaces/"+result.Workspace.ID+"/projects", nil, "", "")
	got := map[string]any{}
	for _, item := range projects["items"].([]any) {
		got[item.(map[string]any)["key"].(string)] = item.(map[string]any)["defaultAssigneeId"]
	}
	if got["PPL"] != ownerID || got["BOT"] != nil {
		t.Fatalf("imported default assignees: %v", got)
	}
}

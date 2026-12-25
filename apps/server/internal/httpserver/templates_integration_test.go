//go:build integration

package httpserver_test

import (
	"encoding/json"
	"testing"
	"time"
)

func TestIssueTemplates(t *testing.T) {
	t.Parallel()
	_, owner, a, b, ownerID := bootMembershipServer(t)
	member, memberID := registerWorkspaceMember(t, owner, a, "member@example.test", "member")
	guest, guestID := registerWorkspaceMember(t, owner, a, "guest@example.test", "guest")
	stranger, _ := registerWorkspaceMember(t, owner, a, "stranger@example.test", "member")
	outsider, _ := registerWorkspaceMember(t, owner, b, "outsider@example.test", "member")
	project := createProjectFixture(t, owner, a, "engineering", "ENG", "Engineering")
	second := createProjectFixture(t, owner, a, "product", "PROD", "Product")
	memberGrant := grantFixture(t, owner, project, memberID, "contributor")
	grantFixture(t, owner, project, guestID, "viewer")
	label, _ := issueRequest(t, owner, 201, "POST", a+"/labels", map[string]string{"projectId": leafID(project), "name": "Bug report"}, "", "")
	foreignLabel, _ := issueRequest(t, owner, 201, "POST", a+"/labels", map[string]string{"projectId": leafID(second), "name": "Other"}, "", "")

	path := project + "/templates"
	desc := json.RawMessage(`{"type":"doc","schemaVersion":1,"content":[{"type":"paragraph","content":[{"type":"text","text":"Steps to reproduce"}]}]}`)
	input := map[string]any{"name": "Bug report", "type": "bug", "title": "Bug: ", "priority": "high", "description": desc,
		"labelIds": []any{label["id"]}, "assigneeIds": []string{ownerID}, "dueOffsetDays": 3}

	issueRequest(t, member, 403, "POST", path, input, "", "")
	issueRequest(t, outsider, 404, "POST", path, input, "", "")
	issueRequest(t, owner, 422, "POST", path, map[string]any{"name": "x", "type": "nope"}, "", "")
	issueRequest(t, owner, 422, "POST", path, map[string]any{"name": "x", "type": "bug", "labelIds": []any{foreignLabel["id"]}}, "", "")
	issueRequest(t, owner, 422, "POST", path, map[string]any{"name": "x", "type": "bug", "startOffsetDays": 5, "dueOffsetDays": 1}, "", "")
	tpl, res := issueRequest(t, owner, 201, "POST", path, input, "", "")
	tag := res.Header.Get("ETag")
	item := path + "/" + tpl["id"].(string)

	// Readers who cannot create issues are refused; people without the project see nothing.
	issueRequest(t, guest, 403, "GET", path, nil, "", "")
	issueRequest(t, stranger, 404, "GET", path, nil, "", "")
	issueRequest(t, stranger, 404, "GET", item, nil, "", "")
	issueRequest(t, outsider, 404, "GET", item, nil, "", "")
	issueRequest(t, member, 404, "GET", second+"/templates/"+tpl["id"].(string), nil, "", "")
	list, _ := issueRequest(t, member, 200, "GET", path, nil, "", "")
	if len(list["items"].([]any)) != 1 {
		t.Fatal("member should list the template")
	}

	// Create from the template; the request overrides the title, the rest comes from the template.
	issues := a + "/issues"
	row, _ := issueRequest(t, member, 201, "POST", issues, map[string]any{"projectId": leafID(project), "templateId": tpl["id"], "title": "Bug: crash on save"}, "", "tpl-1")
	due := time.Now().UTC().AddDate(0, 0, 3).Format(time.DateOnly)
	if row["title"] != "Bug: crash on save" || row["type"] != "bug" || row["priority"] != "high" || row["dueDate"] != due ||
		len(row["labelIds"].([]any)) != 1 || len(row["assigneeIds"].([]any)) != 1 {
		t.Fatalf("template values not applied: %v", row)
	}
	if row["description"].(map[string]any)["content"] == nil {
		t.Fatal("template description missing")
	}
	// Explicit values win, including an empty set.
	row, _ = issueRequest(t, member, 201, "POST", issues, map[string]any{"projectId": leafID(project), "templateId": tpl["id"], "priority": "low", "labelIds": []string{}}, "", "tpl-2")
	if row["title"] != "Bug:" || row["priority"] != "low" || len(row["labelIds"].([]any)) != 0 {
		t.Fatalf("request values must override: %v", row)
	}
	issueRequest(t, member, 422, "POST", issues, map[string]any{"projectId": leafID(project), "templateId": tpl["id"], "type": "task"}, "", "tpl-3")
	issueRequest(t, member, 404, "POST", issues, map[string]any{"projectId": leafID(second), "templateId": tpl["id"], "title": "x"}, "", "tpl-4")
	issueRequest(t, owner, 422, "POST", issues, map[string]any{"projectId": leafID(second), "templateId": tpl["id"], "title": "x"}, "", "tpl-5")

	// Values are revalidated at use: once the assignee leaves the team, the template fails instead of dropping them.
	noTitle := map[string]any{"name": "Chore", "type": "task", "assigneeIds": []string{memberID}}
	chore, _ := issueRequest(t, owner, 201, "POST", path, noTitle, "", "")
	issueRequest(t, owner, 422, "POST", issues, map[string]any{"projectId": leafID(project), "templateId": chore["id"]}, "", "tpl-6")
	revokeGrantFixture(t, owner, project, memberGrant)
	issueRequest(t, owner, 422, "POST", issues, map[string]any{"projectId": leafID(project), "templateId": chore["id"], "title": "Weekly"}, "", "tpl-7")

	// Versioned updates and deletes.
	issueRequest(t, owner, 428, "PUT", item, input, "", "")
	issueRequest(t, owner, 412, "PUT", item, input, `"9"`, "")
	input["name"] = "Bug"
	updated, res := issueRequest(t, owner, 200, "PUT", item, input, tag, "")
	if updated["name"] != "Bug" || updated["version"] != float64(2) {
		t.Fatal("update not applied")
	}
	issueRequest(t, owner, 412, "DELETE", item, nil, tag, "")
	issueRequest(t, owner, 204, "DELETE", item, nil, res.Header.Get("ETag"), "")
	issueRequest(t, owner, 404, "GET", item, nil, "", "")

	// An archived project is read-only, not hidden: its templates and recurrence rules still
	// list for the people who may use them (QA A03-2); changes stay refused.
	workspaceRequest(t, owner, 200, "POST", project+"/archive", nil, workspacePrecondition(workspaceVersion(t, owner, project)))
	archived, _ := issueRequest(t, owner, 200, "GET", path, nil, "", "")
	if len(archived["items"].([]any)) != 1 {
		t.Fatalf("archived project's templates not listed: %v", archived)
	}
	issueRequest(t, owner, 200, "GET", path+"/"+chore["id"].(string), nil, "", "")
	issueRequest(t, owner, 200, "GET", project+"/recurrences", nil, "", "")
	issueRequest(t, guest, 403, "GET", path, nil, "", "")
	issueRequest(t, owner, 403, "POST", path, noTitle, "", "")
}

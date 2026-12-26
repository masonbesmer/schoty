//go:build integration

package httpserver_test

import (
	"fmt"
	"strings"
	"testing"
)

// ADR 0179 (P18-003, P18-004): a transition says which field or how many approvals it still needs, before and after it is
// tried, and `to` gives the way to a status through the defined transitions, or what stops the caller on it.
func TestUnmetRulesAndTransitionRoute(t *testing.T) {
	t.Parallel()
	_, owner, workspace, _, _ := bootMembershipServer(t)
	eng := createProjectFixture(t, owner, workspace, "unm", "UNM", "Unmet")
	writer, writerID := registerWorkspaceMember(t, owner, workspace, "writer@example.test", "member")
	grantFixture(t, owner, eng, writerID, "contributor")
	reader, readerID := registerWorkspaceMember(t, owner, workspace, "reader@example.test", "member")
	grantFixture(t, owner, eng, readerID, "viewer")
	points := createFieldFixture(t, owner, workspace, fieldObject{"name": "Points", "kind": "integer", "active": true})
	setProjectType(t, owner, eng, "task", true, fieldObject{"fieldId": points, "required": false})
	edge := func(n int, name, from, to string, more ...any) fieldObject {
		out := fieldObject{"id": fmt.Sprintf("4d9d1e21-0000-4000-8000-%012d", n), "name": name, "from": from, "to": to}
		for i := 0; i < len(more); i += 2 {
			out[more[i].(string)] = more[i+1]
		}
		return out
	}
	statuses := []fieldObject{workflowStatus("backlog", "backlog"), workflowStatus("todo", "todo"), workflowStatus("active", "active"),
		workflowStatus("done", "done"), workflowStatus("review", "active"), workflowStatus("legacy", "todo"), workflowStatus("archive", "active")}
	flow := draftWorkflow(t, owner, workspace, workflowBody("backlog", statuses, []fieldObject{
		edge(1, "Plan", "backlog", "todo"),
		edge(2, "Start", "todo", "active"),
		edge(3, "Send to review", "active", "review", "validator", fieldObject{"kind": "and", "rules": []fieldObject{
			{"kind": "field-required", "fieldId": points}, {"kind": "children-complete"}}}),
		edge(4, "Ship", "review", "done", "validator", fieldObject{"kind": "approvals", "count": 2}),
		edge(5, "Fast ship", "review", "done", "condition", fieldObject{"kind": "role", "role": "manager"}),
		edge(6, "Park", "todo", "legacy"),
		edge(7, "Put away", "done", "archive"),
	}))
	publishWorkflow(t, owner, flow, `"1"`, "v1", nil)
	issueRequest(t, owner, 200, "PUT", flow+"/settings", fieldObject{"openTransitions": false}, `"2"`, "")
	bindWorkflow(t, owner, eng, flow, 1)
	_, issue := createGraphIssue(t, owner, workspace, eng, "walked", nil)

	route := func(c *client, to string) (names []string, unmet []any) {
		t.Helper()
		page, _ := issueRequest(t, c, 200, "GET", issue+"/transitions?to="+to, nil, "", "")
		got, ok := page["route"].(map[string]any)
		if !ok {
			return nil, nil
		}
		for _, step := range got["steps"].([]any) {
			names = append(names, step.(map[string]any)["name"].(string))
		}
		unmet, _ = got["unmetRules"].([]any)
		return names, unmet
	}
	// A status in the same category as a step on the way is reached, and Done never is a step.
	if got, _ := route(writer, "legacy"); strings.Join(got, ",") != "Plan,Park" {
		t.Fatalf("route to legacy: %v", got)
	}
	if got, unmet := route(writer, "archive"); len(got) != 0 || len(unmet) != 0 {
		t.Fatalf("nothing leads to archive but Done: %v %v", got, unmet)
	}
	got, unmet := route(writer, "review")
	if len(got) != 0 || len(unmet) != 1 || unmet[0].(map[string]any)["fieldName"] != "Points" || unmet[0].(map[string]any)["fieldId"] != points {
		t.Fatalf("route to review names the field: %v %v", got, unmet)
	}
	// Read-only callers get no route and no transitions.
	if page, _ := issueRequest(t, reader, 200, "GET", issue+"/transitions?to=todo", nil, "", ""); page["route"] != nil || len(page["items"].([]any)) != 0 {
		t.Fatalf("viewer: %v", page)
	}

	transitionTo(t, writer, issue, "4d9d1e21-0000-4000-8000-000000000001", "todo")
	transitionTo(t, writer, issue, "4d9d1e21-0000-4000-8000-000000000002", "active")
	page, _ := issueRequest(t, writer, 200, "GET", issue+"/transitions", nil, "", "")
	review := page["items"].([]any)[0].(map[string]any)
	if rules := review["unmetRules"].([]any); len(rules) != 1 || rules[0].(map[string]any)["fieldId"] != points {
		t.Fatalf("offered transition with its unmet rule: %v", review)
	}
	refused, _ := issueRequest(t, writer, 422, "POST", issue+"/transition", fieldObject{"transitionId": review["id"]}, issueTag(t, writer, issue), "empty")
	if rules := refused["unmetRules"].([]any); len(rules) != 1 || rules[0].(map[string]any)["fieldName"] != "Points" || refused["failedRules"].([]any)[0] != "field-required" {
		t.Fatalf("refusal names the field: %v", refused)
	}
	moved, _ := issueRequest(t, writer, 200, "POST", issue+"/transition", fieldObject{"transitionId": review["id"],
		"fields": []fieldObject{{"fieldId": points, "value": fieldObject{"integer": 3}}}}, issueTag(t, writer, issue), "filled")
	if moved["status"] != "review" {
		t.Fatalf("moved with the field: %v", moved["status"])
	}

	// Approvals: how many are given and needed, and by whom.
	issueRequest(t, owner, 200, "POST", issue+"/approvals", nil, issueTag(t, owner, issue), "")
	page, _ = issueRequest(t, writer, 200, "GET", issue+"/transitions", nil, "", "")
	ship := page["items"].([]any)[0].(map[string]any)["unmetRules"].([]any)[0].(map[string]any)
	if ship["kind"] != "approvals" || ship["needed"] != 2.0 || ship["given"] != 1.0 || ship["role"] != "contributor" {
		t.Fatalf("approvals: %v", ship)
	}
	if rules := page["unavailable"].([]any)[0].(map[string]any)["unmetRules"].([]any); rules[0].(map[string]any)["kind"] != "role" {
		t.Fatalf("unavailable: %v", rules)
	}
}

// ADR 0179 (P18-012): a published workflow's draft can be discarded by its administrators; one never published keeps it.
func TestDiscardWorkflowDraft(t *testing.T) {
	t.Parallel()
	_, owner, workspace, _, _ := bootMembershipServer(t)
	member, _ := registerWorkspaceMember(t, owner, workspace, "member@example.test", "member")
	statuses := []fieldObject{workflowStatus("backlog", "backlog"), workflowStatus("done", "done")}
	flow := draftWorkflow(t, owner, workspace, workflowBody("backlog", statuses, []fieldObject{}))
	refused, _ := issueRequest(t, owner, 409, "DELETE", flow+"/draft", nil, `"1"`, "")
	if refused["code"] != "workflow_draft_conflict" {
		t.Fatalf("never published: %v", refused)
	}
	publishWorkflow(t, owner, flow, `"1"`, "v1", nil)
	draft, resp := issueRequest(t, owner, 200, "POST", flow+"/draft", fieldObject{}, `"2"`, "edit")
	if draft["draft"] == nil {
		t.Fatalf("draft: %v", draft)
	}
	issueRequest(t, member, 403, "DELETE", flow+"/draft", nil, resp.Header.Get("ETag"), "")
	issueRequest(t, owner, 412, "DELETE", flow+"/draft", nil, `"1"`, "")
	left, resp := issueRequest(t, owner, 200, "DELETE", flow+"/draft", nil, resp.Header.Get("ETag"), "")
	if left["draft"] != nil || left["latestVersion"] != 1.0 {
		t.Fatalf("discarded: %v", left)
	}
	issueRequest(t, owner, 409, "DELETE", flow+"/draft", nil, resp.Header.Get("ETag"), "")
}

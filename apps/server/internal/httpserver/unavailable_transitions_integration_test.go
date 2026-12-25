//go:build integration

package httpserver_test

import (
	"testing"
)

// ADR 0155 (A07-10): a defined transition whose condition the caller does not meet is not offered, but listed under
// unavailable with the kinds of the failed rules, so the web can show it disabled with the reason.
func TestUnavailableTransitionsCarryTheirReason(t *testing.T) {
	t.Parallel()
	_, owner, workspace, _, _ := bootMembershipServer(t)
	eng := createProjectFixture(t, owner, workspace, "una", "UNA", "Unavailable")
	statuses := []fieldObject{workflowStatus("backlog", "backlog"), workflowStatus("todo", "todo"), workflowStatus("active", "active")}
	plan := "4d9d1e20-0000-4000-8000-000000000001"
	start := "4d9d1e20-0000-4000-8000-000000000002"
	flow := draftWorkflow(t, owner, workspace, workflowBody("backlog", statuses, []fieldObject{
		{"id": plan, "name": "Plan", "from": "backlog", "to": "todo"},
		{"id": start, "name": "Start", "from": "todo", "to": "active", "condition": fieldObject{"kind": "approvals", "count": 1}},
	}))
	publishWorkflow(t, owner, flow, `"1"`, "v1", nil)
	bindWorkflow(t, owner, eng, flow, 1)
	_, issue := createGraphIssue(t, owner, workspace, eng, "gated", nil)
	page, _ := issueRequest(t, owner, 200, "GET", issue+"/transitions", nil, "", "")
	if got := page["unavailable"].([]any); len(got) != 0 {
		t.Fatalf("backlog has nothing unavailable: %v", got)
	}
	transitionTo(t, owner, issue, plan, "todo")
	page, _ = issueRequest(t, owner, 200, "GET", issue+"/transitions", nil, "", "")
	if items := page["items"].([]any); len(items) != 0 {
		t.Fatalf("Start needs an approval and is not offered: %v", items)
	}
	unavailable := page["unavailable"].([]any)
	if len(unavailable) != 1 {
		t.Fatalf("unavailable: %v", unavailable)
	}
	got := unavailable[0].(map[string]any)
	if got["id"] != start || got["name"] != "Start" || got["to"] != "active" {
		t.Fatalf("unavailable transition: %v", got)
	}
	if rules := got["failedRules"].([]any); len(rules) != 1 || rules[0] != "approvals" {
		t.Fatalf("failed rules: %v", rules)
	}
}

//go:build integration

package httpserver_test

import (
	"testing"
)

// ADR 0122: custom field names are unique per workspace in any letter case, on create and on rename (A07b-2); another
// workspace may reuse a name. The transitions page says whether a transition from the issue's current status needs
// approvals, which the web uses to offer Approve (A07b-6).
func TestFieldNamesUniqueAndApprovalsNeeded(t *testing.T) {
	t.Parallel()
	_, owner, workspace, other, _ := bootMembershipServer(t)
	createFieldFixture(t, owner, workspace, fieldObject{"name": "QA Dup", "kind": "short-text", "active": true})
	for _, name := range []string{"QA Dup", "qa dup", "QA DUP"} {
		if got, _ := issueRequest(t, owner, 409, "POST", workspace+"/fields", fieldObject{"name": name, "kind": "integer", "active": true}, "", ""); got["code"] != "field_name_taken" {
			t.Fatalf("duplicate name %q: %v", name, got)
		}
	}
	createFieldFixture(t, owner, other, fieldObject{"name": "QA Dup", "kind": "short-text", "active": true})
	second := createFieldFixture(t, owner, workspace, fieldObject{"name": "Second", "kind": "short-text", "active": true})
	if got, _ := issueRequest(t, owner, 409, "PUT", workspace+"/fields/"+second, fieldObject{"definition": fieldObject{"name": "qa DUP", "kind": "short-text", "active": true}},
		`"1"`, ""); got["code"] != "field_name_taken" {
		t.Fatalf("rename to a taken name: %v", got)
	}
	// The field's own name in another case is a rename, not a clash.
	issueRequest(t, owner, 200, "PUT", workspace+"/fields/"+second, fieldObject{"definition": fieldObject{"name": "SECOND", "kind": "short-text", "active": true}}, `"1"`, "")

	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	ops := createProjectFixture(t, owner, workspace, "ops", "OPS", "Operations")
	statuses := []fieldObject{workflowStatus("backlog", "backlog"), workflowStatus("todo", "todo"), workflowStatus("active", "active")}
	plan := "3c9d1e20-0000-4000-8000-000000000001"
	flow := draftWorkflow(t, owner, workspace, workflowBody("backlog", statuses, []fieldObject{
		{"id": plan, "name": "Plan", "from": "backlog", "to": "todo"},
		{"id": "3c9d1e20-0000-4000-8000-000000000002", "name": "Start", "from": "todo", "to": "active", "validator": fieldObject{"kind": "approvals", "count": 1}},
	}))
	publishWorkflow(t, owner, flow, `"1"`, "v1", nil)
	bindWorkflow(t, owner, eng, flow, 1)
	needed := func(path string) any {
		t.Helper()
		page, _ := issueRequest(t, owner, 200, "GET", path+"/transitions", nil, "", "")
		return page["approvalsNeeded"]
	}
	_, gated := createGraphIssue(t, owner, workspace, eng, "gated", nil)
	if got := needed(gated); got != false {
		t.Fatalf("backlog, whose Plan needs no approval: %v", got)
	}
	transitionTo(t, owner, gated, plan, "todo")
	if got := needed(gated); got != true {
		t.Fatalf("to do, whose Start needs an approval: %v", got)
	}
	_, free := createGraphIssue(t, owner, workspace, ops, "free", nil)
	if got := needed(free); got != false {
		t.Fatalf("built-in workflow: %v", got)
	}
}

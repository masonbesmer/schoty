//go:build integration

package httpserver_test

import (
	"encoding/json"
	"fmt"
	"slices"
	"testing"
)

// ADR 0114 (A07-1, C01-1): a project move into a type whose workflow has open transitions off keeps the issue's
// status only when the mover could reach it there from the initial status through defined transitions whose rules
// pass (the destination project's role, the issue's fields after the move, no approvals, since the move clears
// them, except between two bindings of the same workflow version, ADR 0121). Otherwise the move is refused with 422
// move_status_unreachable naming the failed rules. An open destination keeps the status as before. issue.moved is audited
// with both projects, both keys and the status; a manual open-transitions change with the old and new value (A07-2).
func TestMoveIntoClosedWorkflowFollowsItsRules(t *testing.T) {
	t.Parallel()
	d, owner, workspace, _, _ := bootMembershipServer(t)
	writer, writerID := registerWorkspaceMember(t, owner, workspace, "mover@example.test", "member")
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	lab := createProjectFixture(t, owner, workspace, "lab", "LAB", "Lab")
	ops := createProjectFixture(t, owner, workspace, "ops", "OPS", "Operations")
	for _, project := range []string{eng, lab, ops} {
		grantFixture(t, owner, project, writerID, "contributor")
	}
	resolution := createFieldFixture(t, owner, workspace, fieldObject{"name": "Resolution", "kind": "short-text", "active": true})
	setProjectType(t, owner, eng, "task", true, fieldObject{"fieldId": resolution, "required": false})
	setProjectType(t, owner, lab, "task", true, fieldObject{"fieldId": resolution, "required": false})

	statuses := []fieldObject{workflowStatus("backlog", "backlog"), workflowStatus("todo", "todo"), workflowStatus("active", "active"),
		workflowStatus("done", "done"), workflowStatus("canceled", "canceled")}
	edge := func(n int, name, from, to string, rule string, value fieldObject) fieldObject {
		e := fieldObject{"id": fmt.Sprintf("7d1f3a20-0000-4000-8000-%012d", n), "name": name, "from": from, "to": to}
		if rule != "" {
			e[rule] = value
		}
		return e
	}
	flow := draftWorkflow(t, owner, workspace, workflowBody("backlog", statuses, []fieldObject{
		edge(1, "Plan", "backlog", "todo", "", nil),
		edge(2, "Start", "todo", "active", "validator", fieldObject{"kind": "approvals", "count": 1}),
		edge(3, "Ship", "todo", "done", "validator", fieldObject{"kind": "field-required", "fieldId": resolution}),
		edge(4, "Cancel", "todo", "canceled", "condition", fieldObject{"kind": "role", "role": "manager"}),
		edge(5, "Reopen", "done", "todo", "", nil),
	}))
	if got := publishWorkflow(t, owner, flow, `"1"`, "v1", nil); got["openTransitions"] != false {
		t.Fatalf("a workflow with rules is open: %v", got)
	}
	bindWorkflow(t, owner, eng, flow, 1)

	n := 0
	// inOps creates an issue in OPS (built-in workflow, open) and puts it in status.
	inOps := func(status string) string {
		t.Helper()
		n++
		_, path := createGraphIssue(t, owner, workspace, ops, fmt.Sprintf("moved-%d", n), nil)
		if status != "backlog" {
			issueRequest(t, owner, 200, "POST", path+"/transition", fieldObject{"toStatus": status}, issueTag(t, owner, path), fmt.Sprint("to-", n))
		}
		return path
	}
	move := func(c *client, want int, path, project string, extra fieldObject) map[string]any {
		t.Helper()
		n++
		body := fieldObject{"projectId": leafID(project)}
		for k, v := range extra {
			body[k] = v
		}
		got, _ := issueRequest(t, c, want, "POST", path+"/move", body, issueTag(t, c, path), fmt.Sprint("move-", n))
		return got
	}
	refused := func(got map[string]any, rules ...string) {
		t.Helper()
		failed := []string{}
		if list, ok := got["failedRules"].([]any); ok {
			for _, kind := range list {
				failed = append(failed, kind.(string))
			}
		}
		if got["code"] != "move_status_unreachable" || !slices.Equal(failed, rules) {
			t.Fatalf("want move_status_unreachable naming %v: %v", rules, got)
		}
	}

	// The walk-around of the QA run: To do in ENG, Done in OPS, back to ENG without Resolution.
	_, walk := createGraphIssue(t, writer, workspace, eng, "walk-around", nil)
	issueRequest(t, writer, 200, "POST", walk+"/transition", fieldObject{"toStatus": "todo"}, issueTag(t, writer, walk), "plan-walk")
	if moved := move(writer, 200, walk, ops, nil); moved["status"] != "todo" {
		t.Fatalf("move into the open workflow: %v", moved)
	}
	issueRequest(t, writer, 200, "POST", walk+"/transition", fieldObject{"toStatus": "done"}, issueTag(t, writer, walk), "done-walk")
	refused(move(writer, 422, walk, eng, nil), "field-required")
	if row, _ := issueRequest(t, writer, 200, "GET", walk, nil, "", ""); row["status"] != "done" || row["projectId"] != leafID(ops) {
		t.Fatalf("a refused move changed the issue: %v", row)
	}
	// With Resolution given in the move, Ship's rule passes: the mover could have put it in Done.
	if moved := move(writer, 200, walk, eng, fieldObject{"customFields": []fieldObject{{"fieldId": resolution, "value": fieldObject{"text": "Fixed"}}}}); moved["status"] != "done" {
		t.Fatalf("move with the required field: %v", moved)
	}

	// Approvals: the move clears them, so In progress is never reached by a move.
	refused(move(writer, 422, inOps("active"), eng, nil), "approvals")
	refused(move(owner, 422, inOps("active"), eng, nil), "approvals")
	// Role: a contributor cannot cancel in ENG; a manager (the owner) can, so the owner may move a canceled issue in.
	refused(move(writer, 422, inOps("canceled"), eng, nil), "role")
	canceled := inOps("canceled")
	if moved := move(owner, 200, canceled, eng, nil); moved["status"] != "canceled" {
		t.Fatalf("a manager's move of a canceled issue: %v", moved)
	}
	// A status reached by rule-free transitions, and the initial status, need nothing.
	if moved := move(writer, 200, inOps("todo"), eng, nil); moved["status"] != "todo" {
		t.Fatalf("move into a rule-free status: %v", moved)
	}
	if moved := move(writer, 200, inOps("backlog"), eng, nil); moved["status"] != "backlog" {
		t.Fatalf("move into the initial status: %v", moved)
	}

	// The same workflow version in both projects: the approvals count as given, but the mover's role in the
	// destination still decides (ADR 0121, A07-2): the contributor may not cancel in LAB, the owner may.
	bindWorkflow(t, owner, lab, flow, 1)
	refused(move(writer, 422, canceled, lab, nil), "role")
	if moved := move(owner, 200, canceled, lab, nil); moved["status"] != "canceled" {
		t.Fatalf("move between bindings of the same workflow version: %v", moved)
	}

	// An open destination keeps the status, as ADR 0093 decided (with the ADR 0097 warning).
	current, _ := issueRequest(t, owner, 200, "GET", flow, nil, "", "")
	issueRequest(t, owner, 200, "PUT", flow+"/settings", fieldObject{"openTransitions": true}, fmt.Sprintf(`"%v"`, current["revision"]), "")
	if moved := move(writer, 200, inOps("active"), eng, nil); moved["status"] != "active" {
		t.Fatalf("move into an open workflow: %v", moved)
	}

	// Audit details.
	var details []byte
	if err := d.Owner.QueryRow(t.Context(), `SELECT details FROM audit_events WHERE action = 'issue.moved' AND target_id = $1 ORDER BY id DESC LIMIT 1`,
		leafID(walk)).Scan(&details); err != nil {
		t.Fatal(err)
	}
	var moved map[string]any
	if err := json.Unmarshal(details, &moved); err != nil {
		t.Fatal(err)
	}
	if moved["fromProjectId"] != leafID(ops) || moved["toProjectId"] != leafID(eng) || moved["fromKey"] != "OPS-1" || moved["toKey"] == nil || moved["status"] != "done" {
		t.Fatalf("issue.moved details: %s", details)
	}
	if err := d.Owner.QueryRow(t.Context(), `SELECT details FROM audit_events WHERE action = 'workflow.settings_updated' AND target_id = $1 ORDER BY id DESC LIMIT 1`,
		leafID(flow)).Scan(&details); err != nil {
		t.Fatal(err)
	}
	if string(details) != `{"openTransitions": true, "previousOpenTransitions": false}` {
		t.Fatalf("workflow.settings_updated details: %s", details)
	}
}

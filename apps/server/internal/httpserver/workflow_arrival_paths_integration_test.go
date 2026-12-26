//go:build integration

package httpserver_test

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"
)

// ADR 0121 (amends ADR 0114; QA A07-1, A07-2, A07-3 of 2026-12-15): an issue never arrives in, or is left by a
// binding in, a status of a closed workflow that the person acting could not have put it in under that workflow's
// rules in that project. The ways an issue's project, type binding, workflow version or status change, and where
// each is covered:
//   - create (initial status only), REST transition by status or by id, bulk edit: rows below;
//   - board drag, MCP transition_issue, automation transition, quick add: TestOpenTransitionsOffWhereRules and
//     TestBoardColumnsMovesAndRanks; CSV import: TestCSVImportWorkflowRules;
//   - project move: from an open workflow, from another version, from the same version (rows below);
//   - binding a project type to a workflow version by a project manager, by a workspace owner, to the same binding,
//     to an open workflow, with trashed issues (rows below);
//   - publication of a new version (workspace owners and admins; rows below), the open-transitions setting
//     (owners and admins; TestMoveIntoClosedWorkflowFollowsItsRules), workspace import and backup restore (owners);
//   - trash and restore keep project and status; an issue's type never changes.
func TestEveryWayIntoAClosedWorkflowStatus(t *testing.T) {
	t.Parallel()
	d, owner, workspace, _, _ := bootMembershipServer(t)
	cora, coraID := registerWorkspaceMember(t, owner, workspace, "cora@example.test", "member")
	dan, danID := registerWorkspaceMember(t, owner, workspace, "dan@example.test", "member")
	start := createProjectFixture(t, owner, workspace, "gate", "GATE", "Gate")
	ops := createProjectFixture(t, owner, workspace, "ops", "OPS", "Operations")
	lab := createProjectFixture(t, owner, workspace, "lab", "LAB", "Lab")
	labc := createProjectFixture(t, owner, workspace, "labc", "LABC", "Lab C")
	labv := createProjectFixture(t, owner, workspace, "labv", "LABV", "Lab on version 2")
	own := createProjectFixture(t, owner, workspace, "own", "OWN", "Owner's")
	for project, role := range map[string]string{start: "contributor", ops: "contributor", lab: "manager", labc: "manager"} {
		grantFixture(t, owner, project, coraID, role)
	}
	grantFixture(t, owner, labc, danID, "contributor")
	grantFixture(t, owner, labv, danID, "contributor")
	resolution := createFieldFixture(t, owner, workspace, fieldObject{"name": "Resolution", "kind": "short-text", "active": true})
	for _, project := range []string{start, lab, labc, labv, own} {
		setProjectType(t, owner, project, "task", true, fieldObject{"fieldId": resolution, "required": false})
	}

	statuses := []fieldObject{workflowStatus("backlog", "backlog"), workflowStatus("todo", "todo"), workflowStatus("active", "active"),
		workflowStatus("done", "done"), workflowStatus("canceled", "canceled")}
	id := func(n int) string { return fmt.Sprintf("0b5e2a10-0000-4000-8000-%012d", n) }
	plan, begin, complete, cancel := id(1), id(2), id(3), id(4)
	gated := draftWorkflow(t, owner, workspace, workflowBody("backlog", statuses, []fieldObject{
		{"id": plan, "name": "Plan", "from": "backlog", "to": "todo"},
		{"id": begin, "name": "Start", "from": "todo", "to": "active", "validator": fieldObject{"kind": "approvals", "count": 1}},
		{"id": complete, "name": "Complete", "from": "active", "to": "done", "validator": fieldObject{"kind": "field-required", "fieldId": resolution}},
		{"id": cancel, "name": "Cancel", "from": "active", "to": "canceled", "condition": fieldObject{"kind": "role", "role": "manager"}},
		{"id": id(5), "name": "Reopen", "from": "done", "to": "todo"},
	}))
	revision := func() string {
		row, _ := issueRequest(t, owner, 200, "GET", gated, nil, "", "")
		return fmt.Sprintf(`"%v"`, row["revision"])
	}
	republish := func(key string) {
		t.Helper()
		issueRequest(t, owner, 200, "POST", gated+"/draft", fieldObject{}, revision(), "clone-"+key)
		publishWorkflow(t, owner, gated, revision(), key, nil)
	}
	if got := publishWorkflow(t, owner, gated, `"1"`, "v1", nil); got["openTransitions"] != false {
		t.Fatalf("a workflow with rules is open: %v", got)
	}
	republish("v2") // nothing bound yet: version 2 is the same definition
	free, _ := issueRequest(t, owner, 201, "POST", workspace+"/workflows", fieldObject{"name": "Free", "definition": fieldObject{
		"initialStatus": "backlog", "statuses": statuses, "transitions": []fieldObject{{"id": id(9), "name": "Plan", "from": "backlog", "to": "todo"}}}}, "", "free")
	freePath := workspace + "/workflows/" + free["id"].(string)
	publishWorkflow(t, owner, freePath, `"1"`, "free-v1", nil)
	bindWorkflow(t, owner, start, gated, 1)
	bindWorkflow(t, owner, labv, gated, 2)

	n := 0
	key := func() string { n++; return fmt.Sprint("k-", n) }
	issue := func(c *client, project string) string {
		t.Helper()
		_, path := createGraphIssue(t, c, workspace, project, key(), nil)
		return path
	}
	to := func(c *client, path, status string) {
		t.Helper()
		issueRequest(t, c, 200, "POST", path+"/transition", fieldObject{"toStatus": status}, issueTag(t, c, path), key())
	}
	setResolution := func(c *client, path string) {
		t.Helper()
		issueRequest(t, c, 200, "PATCH", path, fieldObject{"customFields": []fieldObject{{"fieldId": resolution, "value": fieldObject{"text": "Fixed"}}}}, issueTag(t, c, path), "")
	}
	approve := func(c *client, path string) {
		t.Helper()
		issueRequest(t, c, 200, "POST", path+"/approvals", nil, issueTag(t, c, path), "")
	}
	// legit walks an issue of a project on Gated through its rules: Plan, Dan's approval, Start, then Complete
	// (with Resolution) or Cancel, by the given mover.
	legit := func(mover *client, project, end string) string {
		t.Helper()
		path := issue(mover, project)
		transitionTo(t, mover, path, plan, "todo")
		approve(dan, path)
		transitionTo(t, mover, path, begin, "active")
		if end == "done" {
			setResolution(mover, path)
			transitionTo(t, mover, path, complete, "done")
		} else {
			transitionTo(t, mover, path, cancel, "canceled")
		}
		return path
	}
	move := func(c *client, want int, path, project string, extra fieldObject) map[string]any {
		t.Helper()
		body := fieldObject{"projectId": leafID(project)}
		for k, v := range extra {
			body[k] = v
		}
		got, _ := issueRequest(t, c, want, "POST", path+"/move", body, issueTag(t, c, path), key())
		return got
	}
	bind := func(c *client, want int, project, flow string, version int) map[string]any {
		t.Helper()
		got, _ := issueRequest(t, c, want, "PUT", project+"/issue-types/task/workflow", fieldObject{"workflowId": leafID(flow), "version": version},
			workspaceVersion(t, c, project), "")
		return got
	}
	status := func(path string) any {
		row, _ := issueRequest(t, owner, 200, "GET", path, nil, "", "")
		return row["status"]
	}

	keyOf := func(path string) string {
		row, _ := issueRequest(t, owner, 200, "GET", path, nil, "", "")
		return row["key"].(string)
	}
	var labDone, labTrashed, labcDone string
	cases := []struct {
		name   string
		run    func() map[string]any
		code   string   // the problem code, or "" for success
		rules  []string // failedRules of the problem
		status string   // the issue's status after a success
	}{
		{"create starts in the initial status", func() map[string]any {
			row, _ := createGraphIssue(t, cora, workspace, start, key(), nil)
			return row
		}, "", nil, "backlog"},
		{"transition straight to a guarded status", func() map[string]any {
			path := issue(cora, start)
			got, _ := issueRequest(t, cora, 422, "POST", path+"/transition", fieldObject{"toStatus": "done"}, issueTag(t, cora, path), key())
			return got
		}, "transition_unavailable", nil, ""},
		{"transition past a validator", func() map[string]any {
			path := issue(cora, start)
			to(cora, path, "todo")
			got, _ := issueRequest(t, cora, 422, "POST", path+"/transition", fieldObject{"transitionId": begin}, issueTag(t, cora, path), key())
			return got
		}, "transition_validation_failed", []string{"approvals"}, ""},
		{"bulk edit to a guarded status", func() map[string]any {
			row, _ := createGraphIssue(t, cora, workspace, start, key(), nil)
			body, _ := issueRequest(t, cora, 200, "POST", workspace+"/issues/bulk", fieldObject{"items": []fieldObject{{"id": row["id"], "version": row["version"]}},
				"changes": fieldObject{"status": "done"}}, "", key())
			return bulkResults(t, body)[row["id"].(string)]["problem"].(map[string]any)
		}, "transition_unavailable", nil, ""},
		// A07-3: the walk stops at Start's approval, so the refusal names it.
		{"move from the open built-in workflow, Done behind an approval", func() map[string]any {
			path := issue(cora, ops)
			to(cora, path, "done")
			return move(cora, 422, path, start, nil)
		}, "move_status_unreachable", []string{"approvals"}, ""},
		// A07-1: Done on the open built-in workflow, then a manager binds their project to Gated version 1.
		{"a manager binds a type whose issue sits in a status they could not reach", func() map[string]any {
			labDone = issue(cora, lab)
			to(cora, labDone, "done")
			return bind(cora, 409, lab, gated, 1)
		}, "binding_status_unreachable", []string{"approvals"}, ""},
		{"the move after the refused binding", func() map[string]any {
			return move(cora, 422, labDone, start, nil)
		}, "move_status_unreachable", []string{"approvals"}, ""},
		{"a manager binds a type whose issues sit in statuses they could reach", func() map[string]any {
			to(cora, issue(cora, labc), "todo")
			return bind(cora, 200, labc, gated, 1)
		}, "", nil, ""},
		// Version 1 in both projects: the approval was given under the same rules and counts.
		{"same version: Done reached under the rules", func() map[string]any {
			return move(cora, 200, legit(cora, labc, "done"), start, nil)
		}, "", nil, "done"},
		// A07-2: Cora may cancel in LABC (manager) but not in START (contributor).
		{"same version: the mover's role in the destination", func() map[string]any {
			return move(cora, 422, legit(cora, labc, "canceled"), start, nil)
		}, "move_status_unreachable", []string{"role"}, ""},
		{"same version: a manager of the destination", func() map[string]any {
			return move(owner, 200, legit(cora, labc, "canceled"), start, nil)
		}, "", nil, "canceled"},
		{"same version: the move clears a field the status needs", func() map[string]any {
			labcDone = legit(cora, labc, "done")
			return move(cora, 422, labcDone, start, fieldObject{"customFields": []fieldObject{{"fieldId": resolution}}})
		}, "move_status_unreachable", []string{"field-required"}, ""},
		{"another version of the same workflow: approvals do not move", func() map[string]any {
			return move(owner, 422, legit(owner, labv, "done"), start, nil)
		}, "move_status_unreachable", []string{"approvals"}, ""},
		{"a manager binds the binding the type already has", func() map[string]any {
			return bind(cora, 200, labc, gated, 1)
		}, "", nil, ""},
		{"a manager binds another version of the same workflow", func() map[string]any {
			return bind(cora, 409, labc, gated, 2)
		}, "binding_status_unreachable", []string{"approvals"}, ""},
		{"a manager binds a workflow with open transitions", func() map[string]any {
			return bind(cora, 200, lab, freePath, 1)
		}, "", nil, ""},
		{"a trashed issue counts for a binding", func() map[string]any {
			path := issue(cora, lab)
			to(cora, path, "done")
			labTrashed = keyOf(path)
			issueRequest(t, cora, 204, "DELETE", path, nil, issueTag(t, cora, path), key())
			return bind(cora, 409, lab, gated, 1)
		}, "binding_status_unreachable", []string{"approvals"}, ""},
		{"a workspace owner binds a type whose issue sits in Done", func() map[string]any {
			path := issue(owner, own)
			to(owner, path, "done")
			bind(owner, 200, own, gated, 1)
			row, _ := issueRequest(t, owner, 200, "GET", path, nil, "", "")
			return row
		}, "", nil, "done"},
	}
	for _, c := range cases {
		got := c.run()
		if c.code != "" {
			failed := []string{}
			if list, ok := got["failedRules"].([]any); ok {
				for _, kind := range list {
					failed = append(failed, kind.(string))
				}
			}
			if got["code"] != c.code || !slices.Equal(failed, append([]string{}, c.rules...)) {
				t.Fatalf("%s: want %s naming %v: %v", c.name, c.code, c.rules, got)
			}
		} else if c.status != "" && got["status"] != c.status {
			t.Fatalf("%s: want status %s: %v", c.name, c.status, got)
		}
	}

	// The refusal names every stranded issue, trashed ones too (they are restored in their status), and nothing moved.
	refused := bind(cora, 409, lab, gated, 1)
	if detail, _ := refused["detail"].(string); !strings.Contains(detail, keyOf(labDone)+", "+labTrashed) || !strings.Contains(detail, "workspace owner or admin") {
		t.Fatalf("binding refusal detail: %v", refused)
	}
	if status(labDone) != "done" || status(labcDone) != "done" {
		t.Fatal("a refused binding or move changed an issue")
	}

	// A binding is audited with what was bound and what was bound before (C01 side note); a publication, which moves
	// every binding to the new version, with the workflow, version and types.
	var details []byte
	if err := d.Owner.QueryRow(t.Context(), `SELECT details FROM audit_events WHERE action = 'project.updated' AND target_id = $1 ORDER BY id DESC LIMIT 1`,
		leafID(labc)).Scan(&details); err != nil {
		t.Fatal(err)
	}
	var bound map[string]any
	if err := json.Unmarshal(details, &bound); err != nil {
		t.Fatal(err)
	}
	if bound["typeKey"] != "task" || bound["workflowId"] != leafID(gated) || bound["workflowVersion"] != float64(1) ||
		bound["previousWorkflowId"] != leafID(gated) || bound["previousWorkflowVersion"] != float64(1) {
		t.Fatalf("binding audit details: %s", details)
	}
	if err := d.Owner.QueryRow(t.Context(), `SELECT details FROM audit_events WHERE action = 'project.updated' AND target_id = $1 AND details ? 'typeKey' ORDER BY id ASC LIMIT 1`,
		leafID(labc)).Scan(&details); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(details, &bound); err != nil || bound["previousWorkflowId"] != nil || bound["workflowVersion"] != float64(1) {
		t.Fatalf("first binding audit details: %s", details)
	}
	republish("v3")
	if err := d.Owner.QueryRow(t.Context(), `SELECT details FROM audit_events WHERE action = 'project.updated' AND target_id = $1 ORDER BY id DESC LIMIT 1`,
		leafID(start)).Scan(&details); err != nil {
		t.Fatal(err)
	}
	if string(details) != fmt.Sprintf(`{"reason": "workflow_published", "typeKeys": ["task"], "workflowId": "%s", "workflowVersion": 3}`, leafID(gated)) {
		t.Fatalf("publication audit details: %s", details)
	}
	if status(labcDone) != "done" {
		t.Fatal("a publication changed an issue's status")
	}
}

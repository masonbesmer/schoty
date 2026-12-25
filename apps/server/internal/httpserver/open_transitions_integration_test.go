//go:build integration

package httpserver_test

import (
	"slices"
	"testing"
)

// ADR 0093: open transitions, the workflow setting, status history and the issue creator.
func TestOpenTransitionsAndStatusHistory(t *testing.T) {
	t.Parallel()
	d, owner, workspace, other, ownerID := bootMembershipServer(t)
	writer, writerID := registerWorkspaceMember(t, owner, workspace, "writer@example.test", "member")
	reader, readerID := registerWorkspaceMember(t, owner, workspace, "reader@example.test", "member")
	outsider, _ := registerWorkspaceMember(t, owner, other, "outsider@example.test", "member")
	project := createProjectFixture(t, owner, workspace, "engineering", "ENG", "Engineering")
	grantFixture(t, owner, project, writerID, "contributor")
	grantFixture(t, owner, project, readerID, "viewer")

	// The built-in workflow (no binding) always has open transitions.
	issue, path := createGraphIssue(t, owner, workspace, project, "Epic-like", nil)
	if issue["creatorId"] != ownerID {
		t.Fatalf("creatorId: %v", issue["creatorId"])
	}
	page, _ := issueRequest(t, writer, 200, "GET", path+"/transitions", nil, "", "")
	direct := page["directStatuses"].([]any)
	if page["openTransitions"] != true || slices.Contains(direct, "todo") || slices.Contains(direct, "backlog") ||
		!slices.Contains(direct, "active") || !slices.Contains(direct, "done") || !slices.Contains(direct, "canceled") {
		t.Fatalf("direct statuses: %v", page)
	}
	if page, _ := issueRequest(t, reader, 200, "GET", path+"/transitions", nil, "", ""); len(page["directStatuses"].([]any)) != 0 {
		t.Fatalf("a viewer was offered direct moves: %v", page)
	}

	// Direct move: If-Match, request shape and workflow membership are checked; a viewer and an outsider cannot.
	issueRequest(t, writer, 428, "POST", path+"/transition", fieldObject{"toStatus": "done"}, "", "d1")
	issueRequest(t, writer, 412, "POST", path+"/transition", fieldObject{"toStatus": "done"}, `"7"`, "d1")
	issueRequest(t, writer, 422, "POST", path+"/transition", fieldObject{}, `"1"`, "d0")
	issueRequest(t, writer, 422, "POST", path+"/transition", fieldObject{"toStatus": "done", "transitionId": "00000000-0000-4000-8000-000000000001"}, `"1"`, "both")
	if p, _ := issueRequest(t, writer, 422, "POST", path+"/transition", fieldObject{"toStatus": "nowhere"}, `"1"`, "nowhere"); p["code"] != "transition_unavailable" {
		t.Fatalf("unknown status: %v", p)
	}
	issueRequest(t, reader, 403, "POST", path+"/transition", fieldObject{"toStatus": "done"}, `"1"`, "viewer")
	issueRequest(t, outsider, 404, "POST", path+"/transition", fieldObject{"toStatus": "done"}, `"1"`, "outsider")
	row, _ := issueRequest(t, writer, 200, "POST", path+"/transition", fieldObject{"toStatus": "done"}, `"1"`, "d1")
	if row["status"] != "done" || row["version"] != float64(2) {
		t.Fatalf("direct move: %v", row)
	}
	// Replay with the same key returns the same issue.
	if again, _ := issueRequest(t, writer, 200, "POST", path+"/transition", fieldObject{"toStatus": "done"}, `"1"`, "d1"); again["version"] != float64(2) {
		t.Fatalf("replay: %v", again)
	}
	// done → todo is the defined Reopen transition, which toStatus takes.
	row, _ = issueRequest(t, writer, 200, "POST", path+"/transition", fieldObject{"toStatus": "todo"}, `"2"`, "d2")
	if row["status"] != "todo" {
		t.Fatalf("defined transition by status: %v", row)
	}
	if n := count(t, d, `SELECT count(*) FROM audit_events WHERE action = 'issue.transitioned' AND target_id = $1`, issue["id"]); n != 2 {
		t.Fatalf("audit rows: %d", n)
	}
	if n := count(t, d, `SELECT count(*) FROM outbox_events WHERE type = 'issue.transitioned' AND resource_id = $1`, issue["id"]); n != 2 {
		t.Fatalf("outbox rows: %d", n)
	}

	// Status history, newest first, with names from the workflow; the current status has no leftAt.
	history, _ := issueRequest(t, reader, 200, "GET", path+"/status-history", nil, "", "")
	items := history["items"].([]any)
	var got []string
	for _, item := range items {
		got = append(got, item.(map[string]any)["status"].(string))
	}
	if !slices.Equal(got, []string{"todo", "done", "backlog"}) {
		t.Fatalf("history: %v", items)
	}
	first, last := items[0].(map[string]any), items[2].(map[string]any)
	if first["leftAt"] != nil || first["statusName"] != "To do" || first["statusCategory"] != "todo" || last["leftAt"] == nil || last["enteredAt"] != issue["createdAt"] {
		t.Fatalf("history periods: %v", items)
	}
	issueRequest(t, outsider, 404, "GET", path+"/status-history", nil, "", "")
	// Activity entries carry the values of their status change.
	activity, _ := issueRequest(t, reader, 200, "GET", path+"/activity", nil, "", "")
	var moves []string
	for _, item := range activity["items"].([]any) {
		entry := item.(map[string]any)
		if entry["kind"] == "issue.transitioned" {
			moves = append(moves, entry["fromStatus"].(string)+">"+entry["toStatus"].(string))
		} else if entry["toStatus"] != nil {
			t.Fatalf("status values on %v", entry)
		}
	}
	if !slices.Equal(moves, []string{"backlog>done", "done>todo"}) {
		t.Fatalf("activity values: %v", moves)
	}

	// A board move into a column no defined transition reaches moves directly (todo → done).
	board := workspace + "/views/" + defaultBoard(t, owner, workspace, project)["id"].(string)
	columns, _ := issueRequest(t, writer, 200, "GET", board+"/columns", nil, "", "")
	var doneColumn any
	for _, column := range columns["columns"].([]any) {
		if column.(map[string]any)["name"] == "Done" {
			doneColumn = column.(map[string]any)["id"]
		}
	}
	moved, _ := issueRequest(t, writer, 200, "POST", board+"/move-card", fieldObject{"issueId": issue["id"], "columnId": doneColumn}, `"3"`, "board-done")
	if moved["issue"].(map[string]any)["status"] != "done" || moved["columnId"] != doneColumn {
		t.Fatalf("board direct move: %v", moved)
	}

	// A bound workflow: a defined transition's condition still applies, other statuses are direct. A workflow created
	// with rules starts closed (ADR 0097); the owner opens it explicitly here.
	statuses := []fieldObject{workflowStatus("idea", "backlog"), workflowStatus("doing", "active"), workflowStatus("shipped", "done")}
	guarded := fieldObject{"id": "9a3b1f60-4b3e-4b8e-9f15-2f6c1c6f7e01", "name": "Start", "from": "idea", "to": "doing",
		"condition": fieldObject{"kind": "role", "role": "owner"}}
	flow := draftWorkflow(t, owner, workspace, workflowBody("idea", statuses, []fieldObject{guarded}))
	if got, _ := issueRequest(t, owner, 200, "GET", flow, nil, "", ""); got["openTransitions"] != false {
		t.Fatalf("a new workflow with rules has open transitions: %v", got)
	}
	publishWorkflow(t, owner, flow, `"1"`, "open", nil)
	issueRequest(t, owner, 200, "PUT", flow+"/settings", fieldObject{"openTransitions": true}, `"2"`, "")
	bound := createProjectFixture(t, owner, workspace, "product", "PRD", "Product")
	grantFixture(t, owner, bound, writerID, "contributor")
	bindWorkflow(t, owner, bound, flow, 1)
	if got, _ := issueRequest(t, owner, 200, "GET", flow, nil, "", ""); got["openTransitions"] != true {
		t.Fatalf("the owner opened the workflow: %v", got)
	}
	_, boundPath := createGraphIssue(t, owner, workspace, bound, "Bound", nil)
	if p, _ := issueRequest(t, writer, 422, "POST", boundPath+"/transition", fieldObject{"toStatus": "doing"}, `"1"`, "b1"); p["code"] != "transition_unavailable" ||
		!slices.Equal(p["failedRules"].([]any), []any{"role"}) {
		t.Fatalf("a defined transition's condition must apply: %v", p)
	}
	if row, _ := issueRequest(t, writer, 200, "POST", boundPath+"/transition", fieldObject{"toStatus": "shipped"}, `"1"`, "b2"); row["status"] != "shipped" {
		t.Fatalf("direct move under a bound workflow: %v", row)
	}
	issueRequest(t, writer, 422, "POST", boundPath+"/transition", fieldObject{"toStatus": "idea", "fields": []fieldObject{}}, `"2"`, "b3")

	// Only workspace admins change the setting, with the workflow revision; off, only defined transitions move issues.
	issueRequest(t, writer, 403, "PUT", flow+"/settings", fieldObject{"openTransitions": false}, `"3"`, "")
	issueRequest(t, owner, 412, "PUT", flow+"/settings", fieldObject{"openTransitions": false}, `"2"`, "")
	closed, _ := issueRequest(t, owner, 200, "PUT", flow+"/settings", fieldObject{"openTransitions": false}, `"3"`, "")
	if closed["openTransitions"] != false || closed["revision"] != float64(4) {
		t.Fatalf("settings: %v", closed)
	}
	if p, _ := issueRequest(t, writer, 422, "POST", boundPath+"/transition", fieldObject{"toStatus": "idea"}, `"2"`, "b4"); p["code"] != "transition_unavailable" {
		t.Fatalf("closed workflow allowed a direct move: %v", p)
	}
	if page, _ := issueRequest(t, writer, 200, "GET", boundPath+"/transitions", nil, "", ""); page["openTransitions"] != false || len(page["directStatuses"].([]any)) != 0 {
		t.Fatalf("closed workflow page: %v", page)
	}
}

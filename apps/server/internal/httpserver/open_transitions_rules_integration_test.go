//go:build integration

package httpserver_test

import (
	"fmt"
	"strings"
	"testing"

	"schoty/internal/httpserver"
	"schoty/internal/tenancy"
)

// ADR 0097 (amends ADR 0093): a workflow created with rules starts with open transitions off; publishing the version
// that brings a workflow's first rules turns them off; an owner may turn them on again, and later publications keep
// that choice. Bulk edit, automation "transition" actions and MCP transition_issue follow ADR 0093 with the setting
// in each state: a defined transition's rules apply to its own pair, a direct move needs open transitions. Refusals
// name the failed rules (A11-9, A10-1, A10-2), and a publication without Idempotency-Key names the header (A07-8).
func TestOpenTransitionsOffWhereRules(t *testing.T) {
	t.Parallel()
	d, owner, workspace, _, _ := bootServer(t, httpserver.Deps{})
	svc := tenancy.New(d.App)
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	_, bot := agentToken(t, owner, workspace, "Bot", []string{"mcp", "issues:read", "issues:write"}, eng)

	statuses := []fieldObject{workflowStatus("backlog", "backlog"), workflowStatus("todo", "todo"), workflowStatus("active", "active"),
		workflowStatus("done", "done")}
	plan := fieldObject{"id": "5e0c8a52-6f7e-4d2b-9a10-000000000001", "name": "Plan", "from": "backlog", "to": "todo"}
	start := fieldObject{"id": "5e0c8a52-6f7e-4d2b-9a10-000000000002", "name": "Start", "from": "todo", "to": "active"}
	gated := fieldObject{"id": start["id"], "name": "Start", "from": "todo", "to": "active", "validator": fieldObject{"kind": "approvals", "count": 1}}

	// A rule-free workflow starts open; rules in a draft change nothing until they are published.
	flow := draftWorkflow(t, owner, workspace, workflowBody("backlog", statuses, []fieldObject{plan, start}))
	if got, _ := issueRequest(t, owner, 200, "GET", flow, nil, "", ""); got["openTransitions"] != true {
		t.Fatalf("a rule-free workflow starts closed: %v", got)
	}
	if got, _ := issueRequest(t, owner, 200, "PUT", flow+"/draft", workflowBody("backlog", statuses, []fieldObject{plan, gated}), `"1"`, ""); got["openTransitions"] != true {
		t.Fatalf("a draft with rules closed the workflow: %v", got)
	}
	preview := workflowPreview(t, owner, flow, `"2"`, nil)
	if p, _ := issueRequest(t, owner, 400, "POST", flow+"/publish", fieldObject{"mappings": []fieldObject{}, "previewToken": preview["previewToken"]}, `"2"`, ""); p["code"] != "bad_request" ||
		p["title"] != "Send the Idempotency-Key header." {
		t.Fatalf("publish without Idempotency-Key: %v", p)
	}

	// Publishing the first rules turns open transitions off, with an audit record.
	if got := publishWorkflow(t, owner, flow, `"2"`, "v1", nil); got["openTransitions"] != false || got["revision"] != float64(3) {
		t.Fatalf("published first rules: %v", got)
	}
	if n := count(t, d, `SELECT count(*) FROM audit_events WHERE action = 'workflow.settings_updated' AND details->>'reason' = 'rules_published'`); n != 1 {
		t.Fatalf("audit of the closing publication: %d", n)
	}

	// The owner opens it again; publishing more rules keeps that choice.
	issueRequest(t, owner, 200, "PUT", flow+"/settings", fieldObject{"openTransitions": true}, `"3"`, "")
	issueRequest(t, owner, 200, "POST", flow+"/draft", fieldObject{}, `"4"`, "clone")
	if got := publishWorkflow(t, owner, flow, `"5"`, "v2", nil); got["openTransitions"] != true {
		t.Fatalf("a publication overrode the owner's choice: %v", got)
	}

	// A workflow created with rules starts closed.
	ruled := workflowBody("backlog", statuses, []fieldObject{plan, gated})
	ruled["name"] = "Ruled lifecycle" // workflow names are unique in any letter case (A07-7)
	if created, _ := issueRequest(t, owner, 201, "POST", workspace+"/workflows", ruled, "", "ruled"); created["openTransitions"] != false {
		t.Fatalf("a workflow created with rules is open: %v", created)
	}

	bindWorkflow(t, owner, eng, flow, 2)
	issue := func(title string) (fieldObject, string) {
		t.Helper()
		_, path := createGraphIssue(t, owner, workspace, eng, title, nil)
		moved, _ := issueRequest(t, owner, 200, "POST", path+"/transition", fieldObject{"toStatus": "todo"}, issueTag(t, owner, path), "plan-"+title)
		return moved, path
	}
	bulk := func(row fieldObject, status string) map[string]any {
		t.Helper()
		body, _ := issueRequest(t, owner, 200, "POST", workspace+"/issues/bulk", fieldObject{"items": []fieldObject{{"id": row["id"], "version": row["version"]}},
			"changes": fieldObject{"status": status}}, "", fmt.Sprint("bulk-", row["id"], status))
		return bulkResults(t, body)[row["id"].(string)]
	}
	cs := mcpConnect(t, owner.srv, bot.bearer)
	mcpMove := func(path, status string, wantErr bool) (map[string]any, string) {
		t.Helper()
		row, _ := issueRequest(t, owner, 200, "GET", path, nil, "", "")
		return mcpCall(t, cs, "transition_issue", map[string]any{"issue": row["id"], "status": status, "expectedVersion": row["version"]}, wantErr)
	}
	rules := eng + "/automations"
	mover := func(name, word, status string) string {
		t.Helper()
		r := rule(t, owner, rules, name, definition(map[string]any{"type": "issue.updated"}, []map[string]any{
			{"id": "c1", "type": "condition", "condition": map[string]any{"field": "title", "op": "contains", "values": []string{word}}},
			{"id": "a1", "type": "action", "action": map[string]any{"type": "issue.transition", "toStatus": status}},
		}, [3]string{"trigger", "c1", ""}, [3]string{"c1", "a1", "true"}))
		path := rules + "/" + r["id"].(string)
		publish(t, owner, path, r["version"])
		return path
	}
	toActive, toDone := mover("Gate", "gate-me", "active"), mover("Finish", "finish-me", "done")
	dryRun := func(rule, issueID string) map[string]any {
		t.Helper()
		out, _ := issueRequest(t, owner, 200, "POST", rule+"/dry-run", fieldObject{"issueId": issueID, "published": true}, "", "")
		steps := out["steps"].([]any)
		return steps[len(steps)-1].(map[string]any)
	}
	rename := func(path, title string) {
		t.Helper()
		issueRequest(t, owner, 200, "PATCH", path, fieldObject{"title": title}, issueTag(t, owner, path), "")
		drain(t, d, svc)
	}
	lastRun := func(rule string) map[string]any {
		t.Helper()
		runs, _ := issueRequest(t, owner, 200, "GET", rule+"/runs", nil, "", "")
		return runs["items"].([]any)[0].(map[string]any)
	}
	status := func(path string) any {
		t.Helper()
		row, _ := issueRequest(t, owner, 200, "GET", path, nil, "", "")
		return row["status"]
	}

	// Open: Start's approval guards todo → active on every path; todo → done is a direct move.
	a, _ := issue("bulk-open")
	if got := bulk(a, "active"); got["problem"].(map[string]any)["code"] != "transition_validation_failed" {
		t.Fatalf("bulk past the approval: %v", got)
	}
	if got := bulk(a, "done"); got["outcome"] != "updated" {
		t.Fatalf("bulk direct move while open: %v", got)
	}
	_, bPath := issue("mcp-open")
	if _, msg := mcpMove(bPath, "active", true); !strings.Contains(msg, "transition_validation_failed") || !strings.Contains(msg, "failed rules: approvals") {
		t.Fatalf("MCP refusal does not name the rule: %s", msg)
	}
	if _, msg := mcpMove(bPath, "nowhere", true); !strings.Contains(msg, "no status nowhere") || !strings.Contains(msg, "backlog (backlog), todo (todo), active (active), done (done)") {
		t.Fatalf("MCP unknown status: %s", msg)
	}
	if moved, _ := mcpMove(bPath, "done", false); moved["status"] != "done" {
		t.Fatalf("MCP direct move while open: %v", moved)
	}
	c, cPath := issue("open-gate-me")
	if step := dryRun(toActive, c["id"].(string)); step["outcome"] != "would_fail" || !strings.Contains(step["description"].(string), "(approvals)") {
		t.Fatalf("dry run of a refused transition: %v", step)
	}
	rename(cPath, "open-gate-me-again")
	if run := lastRun(toActive); run["status"] != "failed" || !strings.Contains(run["error"].(string), "does not meet the transition's rules (approvals)") {
		t.Fatalf("automation refusal: %v", run)
	}
	if status(cPath) != "todo" {
		t.Fatal("automation passed the approval")
	}
	h, hPath := issue("open-finish-me")
	if step := dryRun(toDone, h["id"].(string)); step["outcome"] != "would_run" {
		t.Fatalf("dry run of a direct move while open: %v", step)
	}
	rename(hPath, "open-finish-me-again")
	if run := lastRun(toDone); run["status"] != "succeeded" || status(hPath) != "done" {
		t.Fatalf("automation direct move while open: %v", run)
	}

	// Closed: only defined transitions move issues, on every path.
	current, _ := issueRequest(t, owner, 200, "GET", flow, nil, "", "")
	issueRequest(t, owner, 200, "PUT", flow+"/settings", fieldObject{"openTransitions": false}, fmt.Sprintf(`"%v"`, current["revision"]), "")
	e, _ := issue("bulk-closed")
	if got := bulk(e, "done"); got["problem"].(map[string]any)["code"] != "transition_unavailable" {
		t.Fatalf("bulk direct move while closed: %v", got)
	}
	_, fPath := issue("mcp-closed")
	if _, msg := mcpMove(fPath, "done", true); !strings.Contains(msg, "transition_unavailable") {
		t.Fatalf("MCP direct move while closed: %s", msg)
	}
	// get_issue names the routes a closed workflow leaves (QA A11-2); a retried move through a defined
	// transition replays, by status and by transition id (QA A11-1).
	fRow, _ := issueRequest(t, owner, 200, "GET", fPath, nil, "", "")
	if got, _ := mcpCall(t, cs, "get_issue", map[string]any{"issue": fRow["id"]}, false); fmt.Sprint(got["availableTransitions"]) != fmt.Sprintf("[map[id:%s name:Start to:active]]", start["id"]) ||
		len(got["directStatuses"].([]any)) != 0 {
		t.Fatalf("MCP routes while closed: %v", got)
	}
	for i, move := range []map[string]any{{"status": "TODO"}, {"transition": plan["id"]}} {
		_, path := createGraphIssue(t, owner, workspace, eng, fmt.Sprint("mcp-replay-", i), nil)
		row, _ := issueRequest(t, owner, 200, "GET", path, nil, "", "")
		move["issue"], move["expectedVersion"], move["idempotencyKey"] = row["id"], row["version"], fmt.Sprint("mcp-replay-", i)
		first, _ := mcpCall(t, cs, "transition_issue", move, false)
		again, _ := mcpCall(t, cs, "transition_issue", move, false)
		if first["status"] != "todo" || again["status"] != "todo" || again["version"] != first["version"] {
			t.Fatalf("MCP replay %v: %v %v", move, first, again)
		}
	}
	g, gPath := issue("closed-finish-me")
	if step := dryRun(toDone, g["id"].(string)); step["outcome"] != "would_fail" || !strings.Contains(step["description"].(string), "no transition leads there") {
		t.Fatalf("dry run of a direct move while closed: %v", step)
	}
	rename(gPath, "closed-finish-me-again")
	if run := lastRun(toDone); run["status"] != "failed" || !strings.Contains(run["error"].(string), "no transition leads there") || status(gPath) != "todo" {
		t.Fatalf("automation direct move while closed: %v", run)
	}
}

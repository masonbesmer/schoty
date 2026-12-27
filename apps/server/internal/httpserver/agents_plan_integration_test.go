//go:build integration

package httpserver_test

import (
	"fmt"
	"slices"
	"strings"
	"testing"

	"schoty/internal/httpserver"
)

// ADR 0078: a plan stage, a person's approval of the plan as the gate of the stages that
// need it, and out-of-plan permission requests.
func TestAgentPlanApproval(t *testing.T) {
	t.Parallel()
	d, owner, workspace, _, _ := bootServer(t, httpserver.Deps{})
	ops := createProjectFixture(t, owner, workspace, "ops", "OPS", "Operations")
	dev, devID := registerWorkspaceMember(t, owner, workspace, "dev@example.com", "member")
	grantFixture(t, owner, ops, devID, "contributor")
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	botID, bot := agentToken(t, owner, workspace, "Triager", []string{"agent"}, ops, eng)
	profile, _ := issueRequest(t, owner, 201, "POST", workspace+"/agent-profiles", fieldObject{"serviceIdentityId": botID, "displayName": "Triager",
		"avatarColor": "#336699", "capabilities": []string{"ops"}, "startApproval": false}, "", "")
	// ADR 0080: manual by default; an admin opts in to auto-merge, audited with old and new.
	if profile["mergePolicy"] != "manual" {
		t.Fatalf("default merge policy: %v", profile)
	}
	issueRequest(t, owner, 422, "PATCH", workspace+"/agent-profiles/"+profile["id"].(string), fieldObject{"mergePolicy": "always"}, fmt.Sprintf(`"%v"`, profile["version"]), "")
	issueRequest(t, dev, 403, "PATCH", workspace+"/agent-profiles/"+profile["id"].(string), fieldObject{"mergePolicy": "auto"}, fmt.Sprintf(`"%v"`, profile["version"]), "")
	if p, _ := issueRequest(t, owner, 200, "PATCH", workspace+"/agent-profiles/"+profile["id"].(string), fieldObject{"mergePolicy": "auto"}, fmt.Sprintf(`"%v"`, profile["version"]), ""); p["mergePolicy"] != "auto" {
		t.Fatalf("auto-merge profile: %v", p)
	}
	if count(t, d, `SELECT count(*) FROM audit_events WHERE action = 'agent_profile.updated' AND details->'mergePolicy'->>'old' = 'manual' AND details->'mergePolicy'->>'new' = 'auto'`) != 1 {
		t.Fatal("merge policy change audited")
	}

	none := func(s map[string]any) map[string]any { s["workspace"] = "none"; return s }
	planStage := none(stage("plan", "ops", nil, false, nil, nil))
	planStage["plan"] = true
	act := none(stage("act", "ops", []string{"plan"}, true, nil, nil))
	// The stage that needs the plan must be gated.
	ungated := none(stage("act", "ops", []string{"plan"}, false, nil, nil))
	draft, _ := issueRequest(t, owner, 201, "POST", ops+"/pipelines", fieldObject{"name": "Bad", "draft": pipelineDef(planStage, ungated)}, "", "")
	if len(draft["draftProblems"].([]any)) == 0 {
		t.Fatalf("ungated stage after a plan: %v", draft)
	}
	pipeline := publishedPipeline(t, owner, ops, "Triage", pipelineDef(planStage, act))

	issue, _ := issueRequest(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(ops), "title": "Tidy the backlog"}, "", "p1")
	run, _ := issueRequest(t, dev, 201, "POST", workspace+"/issues/"+issue["id"].(string)+"/agent-runs",
		fieldObject{"pipelineId": pipeline, "agentProfileId": profile["id"]}, "", "")
	runID := run["id"].(string)
	l := claim(t, bot, workspace, runID)
	runPath := workspace + "/agent-runs/" + runID
	asks := runPath + "/approval-requests"
	plan := fieldObject{"summary": "Label stale issues", "steps": []string{"List issues", "Label the stale ones"},
		"grants": []fieldObject{{"tool": "mcp__schoty__update_issue", "why": "add labels"}, {"tool": "mcp__schoty__get_issue", "why": "read"},
			{"tool": "Bash", "why": "everything"}}}
	ask := func(kind, stageID string, payload fieldObject) fieldObject {
		return l.with(fieldObject{"kind": kind, "stageId": stageID, "summary": "Approve the plan", "payload": payload})
	}

	if snap, _ := issueRequest(t, bot, 200, "GET", runPath+"/pipeline", nil, "", ""); snap["mergePolicy"] != "auto" {
		t.Fatalf("snapshot merge policy: %v", snap["mergePolicy"])
	}
	issueRequest(t, bot, 200, "POST", runPath+"/events", l.with(fieldObject{"seq": 1, "stageId": "plan", "stageState": "running"}), "", "")
	if out, _ := issueRequest(t, bot, 409, "POST", asks, ask("plan", "act", plan), "", ""); out["code"] != "plan_not_ready" {
		t.Fatalf("plan before the plan stage succeeded: %v", out)
	}
	issueRequest(t, bot, 200, "POST", runPath+"/events", l.with(fieldObject{"seq": 2, "stageId": "plan", "stageState": "succeeded"}), "", "")
	issueRequest(t, bot, 422, "POST", asks, ask("plan", "act", fieldObject{"summary": "x", "steps": []string{}}), "", "")
	issueRequest(t, bot, 422, "POST", asks, ask("plan", "act", fieldObject{"summary": "x", "steps": []string{"a"}, "grants": []fieldObject{{"tool": "rm -rf /", "why": "x"}}}), "", "")
	for _, payload := range []fieldObject{
		{"summary": "x", "steps": []string{"a"}, "Grants": []fieldObject{{"tool": "Bash", "why": "x"}}},
		{"summary": "x", "steps": []string{"a"}, "grants": []fieldObject{{"Tool": "Bash", "why": "x"}}},
	} {
		if out, _ := issueRequest(t, bot, 422, "POST", asks, ask("plan", "act", payload), "", ""); !strings.Contains(fmt.Sprint(out["fieldErrors"]), "invalid_plan") {
			t.Fatalf("plan with other names: %v", out)
		}
	}
	issueRequest(t, bot, 422, "POST", asks, ask("plan", "plan", plan), "", "")
	// A stage approval cannot stand in for the plan approval.
	issueRequest(t, bot, 422, "POST", asks, ask("stage", "act", fieldObject{}), "", "")
	if out, _ := issueRequest(t, bot, 409, "POST", runPath+"/events", l.with(fieldObject{"seq": 3, "stageId": "act", "stageState": "running"}), "", ""); out["code"] != "approval_required" {
		t.Fatalf("act before the plan approval: %v", out)
	}
	asked, _ := issueRequest(t, bot, 201, "POST", asks, ask("plan", "act", plan), "", "")
	if asked["kind"] != "plan" || asked["payload"].(map[string]any)["summary"] != "Label stale issues" || asked["mergePolicy"] != "auto" {
		t.Fatalf("plan approval: %v", asked)
	}
	if out, _ := issueRequest(t, bot, 409, "POST", runPath+"/run-token", l.with(fieldObject{}), "", ""); out["code"] != "plan_not_approved" {
		t.Fatalf("run token before the plan is approved: %v", out)
	}
	issueRequest(t, dev, 200, "POST", workspace+"/approvals/"+asked["id"].(string)+"/approve", fieldObject{}, "", "")
	issueRequest(t, bot, 200, "POST", runPath+"/heartbeat", l.with(fieldObject{}), "", "")
	issueRequest(t, bot, 200, "POST", runPath+"/events", l.with(fieldObject{"seq": 3, "stageId": "act", "stageState": "running"}), "", "")

	// Run token: the plan's Schoty tools, in the run's project, while the claim holds.
	issueRequest(t, bot, 409, "POST", runPath+"/run-token", fieldObject{"fence": l.fence, "leaseSecret": "wrong"}, "", "")
	tok, _ := issueRequest(t, bot, 201, "POST", runPath+"/run-token", l.with(fieldObject{}), "", "")
	token := tok["token"].(string)
	if tools := tok["tools"].([]any); len(tools) != 2 || tools[0] != "get_issue" || tools[1] != "update_issue" ||
		!strings.Contains(fmt.Sprint(tok["scopes"]), "issues:write") {
		t.Fatalf("run token grants: %v", tok)
	}
	runClient := &client{t: t, srv: owner.srv, bearer: token}
	if out, _ := issueRequest(t, runClient, 403, "GET", workspace+"/issues/"+issue["id"].(string), nil, "", ""); out["code"] != "token_not_allowed" {
		t.Fatalf("a run token on the REST API: %v", out)
	}
	other, _ := issueRequest(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(eng), "title": "Elsewhere"}, "", "e1")
	cs := mcpConnect(t, owner.srv, token)
	if names := mcpToolNames(t, cs); !slices.Equal(names, []string{"get_issue", "update_issue"}) {
		t.Fatalf("run token's tools: %v", names) // only the plan's grants (ADR 0098)
	}
	got, _ := mcpCall(t, cs, "get_issue", map[string]any{"issue": issue["id"]}, false)
	mcpCall(t, cs, "update_issue", map[string]any{"issue": issue["id"], "expectedVersion": got["version"], "title": "Tidy the backlog (triaged)"}, false)
	if _, text := mcpCall(t, cs, "add_comment", map[string]any{"issue": issue["id"], "body": "x", "expectedVersion": 2}, true); !strings.Contains(text, "tool_not_granted") {
		t.Fatalf("an ungranted Schoty write: %s", text)
	}
	if _, text := mcpCall(t, cs, "get_issue", map[string]any{"issue": other["id"]}, true); !strings.Contains(text, "not_found") {
		t.Fatalf("an issue outside the run's project: %s", text)
	}
	if count(t, d, `SELECT count(*) FROM audit_events WHERE target_id = $1 AND details->>'agentRunId' = $2 AND length(details->>'planHash') = 64`,
		issue["id"], runID) == 0 {
		t.Fatal("the run token's write is audited with the run and the plan's hash")
	}

	// Out of plan: the agent asks to use a tool while its stage runs.
	issueRequest(t, bot, 422, "POST", asks, ask("permission", "act", fieldObject{"tool": "Bash"}), "", "")
	issueRequest(t, bot, 422, "POST", asks, ask("permission", "act", fieldObject{"Tool": "Bash", "input": fieldObject{}}), "", "")
	perm, _ := issueRequest(t, bot, 201, "POST", asks, ask("permission", "act", fieldObject{"tool": "Bash", "input": fieldObject{"command": "rm -rf build"}}), "", "")
	if perm["kind"] != "permission" {
		t.Fatalf("permission: %v", perm)
	}
	issueRequest(t, dev, 200, "POST", workspace+"/approvals/"+perm["id"].(string)+"/reject", fieldObject{"comment": "Not that"}, "", "")
	beat, _ := issueRequest(t, bot, 200, "POST", runPath+"/heartbeat", l.with(fieldObject{}), "", "")
	if a, _ := beat["approval"].(map[string]any); beat["state"] != "running" || a["kind"] != "permission" || a["state"] != "rejected" {
		t.Fatalf("a rejected permission denies the call and the stage goes on: %v", beat)
	}

	// Ending the claim ends the run token.
	issueRequest(t, dev, 200, "POST", runPath+"/cancel", nil, "", "")
	if resp := mcpPost(t, owner.srv, token, nil); resp.StatusCode != 401 {
		t.Fatalf("run token after the run was canceled: %d", resp.StatusCode)
	}
}

// ADR 0205: a person sends a plan back with what should change; the plan stage runs again and
// the agent asks for approval of the revised plan.
func TestAgentPlanChanges(t *testing.T) {
	t.Parallel()
	d, owner, workspace, _, _ := bootServer(t, httpserver.Deps{})
	ops := createProjectFixture(t, owner, workspace, "ops", "OPS", "Operations")
	dev, devID := registerWorkspaceMember(t, owner, workspace, "dev@example.com", "member")
	grantFixture(t, owner, ops, devID, "contributor")
	reader, readerID := registerWorkspaceMember(t, owner, workspace, "reader@example.com", "member")
	grantFixture(t, owner, ops, readerID, "viewer")
	botID, bot := agentToken(t, owner, workspace, "Planner", []string{"agent"}, ops)
	profile, _ := issueRequest(t, owner, 201, "POST", workspace+"/agent-profiles", fieldObject{"serviceIdentityId": botID, "displayName": "Planner",
		"avatarColor": "#336699", "capabilities": []string{"ops"}, "startApproval": false}, "", "")
	planStage := stage("plan", "ops", nil, false, nil, nil)
	planStage["plan"] = true
	pipeline := publishedPipeline(t, owner, ops, "Plan", pipelineDef(planStage, stage("act", "ops", []string{"plan"}, true, nil, nil)))
	issue, _ := issueRequest(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(ops), "title": "Tidy"}, "", "p1")
	run, _ := issueRequest(t, dev, 201, "POST", workspace+"/issues/"+issue["id"].(string)+"/agent-runs",
		fieldObject{"pipelineId": pipeline, "agentProfileId": profile["id"]}, "", "")
	runPath := workspace + "/agent-runs/" + run["id"].(string)
	l := claim(t, bot, workspace, run["id"].(string))
	seq := 0
	report := func(status int, stageID, state string) {
		t.Helper()
		body := l.with(fieldObject{"seq": seq + 1, "stageId": stageID, "stageState": state})
		issueRequest(t, bot, status, "POST", runPath+"/events", body, "", "")
		if status == 200 {
			seq++
		}
	}
	ask := func(status int, kind string, payload fieldObject, revisable bool) string {
		t.Helper()
		stageID := "act"
		if kind == "question" {
			stageID = "plan"
		}
		out, _ := issueRequest(t, bot, status, "POST", runPath+"/approval-requests", l.with(fieldObject{"kind": kind, "stageId": stageID,
			"summary": "Decide", "payload": payload, "revisable": revisable}), "", "")
		id, _ := out["id"].(string)
		return id
	}
	plan := func(summary string) fieldObject {
		return fieldObject{"summary": summary, "steps": []string{"One"}}
	}
	send := func(c *client, status int, id, changes string) map[string]any {
		t.Helper()
		out, _ := issueRequest(t, c, status, "POST", workspace+"/approvals/"+id+"/request-changes", fieldObject{"changes": changes}, "", "")
		return out
	}
	report(200, "plan", "running")
	ask(422, "question", fieldObject{"question": "Which?"}, true) // only a plan is revised
	report(200, "plan", "succeeded")

	first := ask(201, "plan", plan("First"), true)
	send(dev, 422, first, " ")
	send(dev, 422, first, strings.Repeat("x", 8001))
	send(reader, 403, first, "No")
	send(bot, 403, first, "No")
	out := send(dev, 200, first, "Leave the labels alone")
	if out["state"] != "changes_requested" || out["answer"] != "Leave the labels alone" || out["revisable"] != true || out["decidedBy"] != devID {
		t.Fatalf("changes requested: %v", out)
	}
	if again := send(dev, 409, first, "More"); again["code"] != "approval_decided" {
		t.Fatalf("a second request: %v", again)
	}
	beat, _ := issueRequest(t, bot, 200, "POST", runPath+"/heartbeat", l.with(fieldObject{}), "", "")
	if a, _ := beat["approval"].(map[string]any); beat["state"] != "running" || a["state"] != "changes_requested" || a["answer"] != "Leave the labels alone" {
		t.Fatalf("heartbeat: %v", beat)
	}
	detail, _ := issueRequest(t, dev, 200, "GET", runPath, nil, "", "")
	if s := detail["stages"].([]any)[0].(map[string]any); s["state"] != "running" || s["finishedAt"] != nil {
		t.Fatalf("plan stage while the plan is revised: %v", s)
	}
	if count(t, d, `SELECT count(*) FROM audit_events WHERE action = 'approval.changes_requested' AND details->>'answerLength' = '22' AND details::text NOT LIKE '%labels%'`) != 1 {
		t.Fatal("the request is audited without its text")
	}

	// The plan sent back approves nothing, and the agent may ask while it revises.
	report(409, "act", "running")
	if ask(409, "plan", plan("Too early"), true) != "" {
		t.Fatal("a plan before the plan stage succeeded again")
	}
	question := ask(201, "question", fieldObject{"question": "Which labels?"}, false)
	if refused := send(dev, 409, question, "x"); refused["code"] != "plan_not_revisable" {
		t.Fatalf("changes to a question: %v", refused)
	}
	issueRequest(t, dev, 200, "POST", workspace+"/approvals/"+question+"/approve", fieldObject{"answer": "All"}, "", "")
	report(200, "plan", "succeeded")
	report(409, "act", "running")

	// An agent that cannot revise its plan does not offer it.
	second := ask(201, "plan", plan("Second"), false)
	if refused := send(dev, 409, second, "x"); refused["code"] != "plan_not_revisable" {
		t.Fatalf("changes to a plan that is not revisable: %v", refused)
	}
	pending, _ := issueRequest(t, dev, 200, "GET", workspace+"/approvals?state=pending", nil, "", "")
	if items := pending["items"].([]any); len(items) != 1 || items[0].(map[string]any)["id"] != second {
		t.Fatalf("only the newest plan waits: %v", items)
	}
	issueRequest(t, dev, 200, "POST", workspace+"/approvals/"+second+"/approve", fieldObject{}, "", "")
	report(200, "act", "running")

	// A requeued run plans again while a stage still needs the plan: the new claim does not have it.
	issueRequest(t, bot, 200, "POST", runPath+"/complete", l.with(fieldObject{"outcome": "failed"}), "", "")
	requeued, _ := issueRequest(t, dev, 200, "POST", runPath+"/requeue", nil, "", "")
	for _, s := range requeued["stages"].([]any) {
		if s.(map[string]any)["state"] != "pending" {
			t.Fatalf("stages after the requeue: %v", requeued["stages"])
		}
	}
	l = claim(t, bot, workspace, run["id"].(string))
	report(200, "plan", "running")
	report(200, "plan", "succeeded")
	third := ask(201, "plan", plan("Third"), true)
	issueRequest(t, dev, 200, "POST", workspace+"/approvals/"+third+"/approve", fieldObject{}, "", "")
	report(200, "act", "running")
	report(200, "act", "succeeded")
	// Nothing needs the plan any more, so it is not written again.
	issueRequest(t, bot, 200, "POST", runPath+"/complete", l.with(fieldObject{"outcome": "failed"}), "", "")
	requeued, _ = issueRequest(t, dev, 200, "POST", runPath+"/requeue", nil, "", "")
	if s := requeued["stages"].([]any)[0].(map[string]any); s["state"] != "succeeded" {
		t.Fatalf("plan stage of a carried out plan: %v", s)
	}
}

//go:build integration

package httpserver_test

import (
	"testing"

	"schoty/internal/httpserver"
)

// ADR 0078: a plan stage, a person's approval of the plan as the gate of the stages that
// need it, and out-of-plan permission requests.
func TestAgentPlanApproval(t *testing.T) {
	_, owner, org, _, _ := bootServer(t, httpserver.Deps{})
	team := createTeamFixture(t, owner, org, "ops", "Operations")
	ops := createProjectFixture(t, owner, org, team, "ops", "OPS", "Operations")
	dev, devID := registerOrgMember(t, owner, org, "dev@example.com", "member")
	grantFixture(t, owner, ops, "userId", devID, "contributor")
	botID, bot := agentToken(t, owner, org, "Triager", []string{"agent"}, ops)
	profile, _ := issueRequest(t, owner, 201, "POST", org+"/agent-profiles", fieldObject{"serviceIdentityId": botID, "displayName": "Triager",
		"avatarColor": "#336699", "capabilities": []string{"ops"}, "startApproval": false}, "", "")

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

	issue, _ := issueRequest(t, owner, 201, "POST", org+"/issues", fieldObject{"projectId": leafID(ops), "title": "Tidy the backlog"}, "", "p1")
	run, _ := issueRequest(t, dev, 201, "POST", org+"/issues/"+issue["id"].(string)+"/agent-runs",
		fieldObject{"pipelineId": pipeline, "agentProfileId": profile["id"]}, "", "")
	runID := run["id"].(string)
	l := claim(t, bot, org, runID)
	runPath := org + "/agent-runs/" + runID
	asks := runPath + "/approval-requests"
	plan := fieldObject{"summary": "Label stale issues", "steps": []string{"List issues", "Label the stale ones"},
		"grants": []fieldObject{{"tool": "mcp__schoty__update_issue", "why": "add labels"}, {"tool": "Bash", "why": "everything"}}}
	ask := func(kind, stageID string, payload fieldObject) fieldObject {
		return l.with(fieldObject{"kind": kind, "stageId": stageID, "summary": "Approve the plan", "payload": payload})
	}

	issueRequest(t, bot, 200, "POST", runPath+"/events", l.with(fieldObject{"seq": 1, "stageId": "plan", "stageState": "running"}), "", "")
	if out, _ := issueRequest(t, bot, 409, "POST", asks, ask("plan", "act", plan), "", ""); out["code"] != "plan_not_ready" {
		t.Fatalf("plan before the plan stage succeeded: %v", out)
	}
	issueRequest(t, bot, 200, "POST", runPath+"/events", l.with(fieldObject{"seq": 2, "stageId": "plan", "stageState": "succeeded"}), "", "")
	issueRequest(t, bot, 422, "POST", asks, ask("plan", "act", fieldObject{"summary": "x", "steps": []string{}}), "", "")
	issueRequest(t, bot, 422, "POST", asks, ask("plan", "act", fieldObject{"summary": "x", "steps": []string{"a"}, "grants": []fieldObject{{"tool": "rm -rf /", "why": "x"}}}), "", "")
	issueRequest(t, bot, 422, "POST", asks, ask("plan", "plan", plan), "", "")
	// A stage approval cannot stand in for the plan approval.
	issueRequest(t, bot, 422, "POST", asks, ask("stage", "act", fieldObject{}), "", "")
	if out, _ := issueRequest(t, bot, 409, "POST", runPath+"/events", l.with(fieldObject{"seq": 3, "stageId": "act", "stageState": "running"}), "", ""); out["code"] != "approval_required" {
		t.Fatalf("act before the plan approval: %v", out)
	}
	asked, _ := issueRequest(t, bot, 201, "POST", asks, ask("plan", "act", plan), "", "")
	if asked["kind"] != "plan" || asked["payload"].(map[string]any)["summary"] != "Label stale issues" {
		t.Fatalf("plan approval: %v", asked)
	}
	issueRequest(t, dev, 200, "POST", org+"/approvals/"+asked["id"].(string)+"/approve", fieldObject{}, "", "")
	issueRequest(t, bot, 200, "POST", runPath+"/heartbeat", l.with(fieldObject{}), "", "")
	issueRequest(t, bot, 200, "POST", runPath+"/events", l.with(fieldObject{"seq": 3, "stageId": "act", "stageState": "running"}), "", "")

	// Out of plan: the agent asks to use a tool while its stage runs.
	issueRequest(t, bot, 422, "POST", asks, ask("permission", "act", fieldObject{"tool": "Bash"}), "", "")
	perm, _ := issueRequest(t, bot, 201, "POST", asks, ask("permission", "act", fieldObject{"tool": "Bash", "input": fieldObject{"command": "rm -rf build"}}), "", "")
	if perm["kind"] != "permission" {
		t.Fatalf("permission: %v", perm)
	}
	issueRequest(t, dev, 200, "POST", org+"/approvals/"+perm["id"].(string)+"/reject", fieldObject{"comment": "Not that"}, "", "")
	beat, _ := issueRequest(t, bot, 200, "POST", runPath+"/heartbeat", l.with(fieldObject{}), "", "")
	if a, _ := beat["approval"].(map[string]any); beat["state"] != "running" || a["kind"] != "permission" || a["state"] != "rejected" {
		t.Fatalf("a rejected permission denies the call and the stage goes on: %v", beat)
	}
}

//go:build integration

package httpserver_test

import (
	"fmt"
	"strings"
	"testing"

	"schoty/internal/httpserver"
	"schoty/internal/tenancy"
)

// V4-8 M1: a run's currency must be every applicable money budget's currency, whatever
// the estimate. Usage of unknown cost under a money limit is recorded as cost unknown, not a
// breach (ADR 0141); measured spend over it is.
func TestAgentRunMoneyBudgetsCannotBeBypassed(t *testing.T) {
	t.Parallel()
	d, owner, workspace, _, _ := bootServer(t, httpserver.Deps{})
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	profile, agent, _ := agentProfileFixture(t, owner, workspace, "Coder", []string{"planning"}, false, eng)
	pipeline := publishedPipeline(t, owner, eng, "Triage", pipelineDef(stage("triage", "planning", nil, false, nil, nil)))
	budget, _ := issueRequest(t, owner, 201, "POST", workspace+"/budgets", fieldObject{"scope": "workspace", "period": "total", "limitMinor": 1000, "currency": "EUR"}, "", "")
	issue, _ := issueRequest(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(eng), "title": "Spend"}, "", "m1")
	runs := workspace + "/issues/" + issue["id"].(string) + "/agent-runs"
	body := fieldObject{"pipelineId": pipeline, "agentProfileId": profile["id"], "budgetEstimate": fieldObject{"currency": "USD"}}
	if out, _ := issueRequest(t, owner, 409, "POST", runs, body, "", ""); out["code"] != "budget_currency_mismatch" ||
		!strings.Contains(out["title"].(string), "counted in USD, but the workspace's budget is in EUR") {
		t.Fatalf("a zero estimate in another currency: %v", out)
	}
	delete(body, "budgetEstimate")
	run, _ := issueRequest(t, owner, 201, "POST", runs, body, "", "")
	id := run["id"].(string)
	if count(t, d, `SELECT count(*) FROM agent_runs WHERE id = $1 AND currency = 'EUR'`, id) != 1 {
		t.Fatal("the run's currency defaults to the money budget's")
	}
	l := claim(t, agent, workspace, id)
	// Usage without a cost is recorded as cost unknown: no breach, no cancel request (QA A11-4, ADR 0141).
	res, _ := issueRequest(t, agent, 200, "POST", workspace+"/agent-runs/"+id+"/usage", l.with(fieldObject{"usageId": "u1", "inputTokens": 10, "outputTokens": 5}), "", "")
	if res["budgetBreached"] != false || res["cancelRequested"] != false || res["costUnknown"] != true {
		t.Fatalf("usage of unknown cost under a money limit: %v", res)
	}
	if count(t, d, `SELECT count(*) FROM ai_budgets WHERE id = $1 AND breached_at IS NOT NULL`, budget["id"]) != 0 {
		t.Fatal("unknown cost marked the budget breached")
	}
	listed, _ := issueRequest(t, owner, 200, "GET", workspace+"/agent-runs", nil, "", "")
	if items := listed["items"].([]any); len(items) != 1 || items[0].(map[string]any)["costUnknown"] != true || items[0].(map[string]any)["budgetBreached"] != false {
		t.Fatalf("run list: %v", listed)
	}
	// Measured spend over the money limit is a breach.
	res, _ = issueRequest(t, agent, 200, "POST", workspace+"/agent-runs/"+id+"/usage", l.with(fieldObject{"usageId": "u2", "inputTokens": 10, "outputTokens": 5, "costMinor": 1001, "currency": "EUR"}), "", "")
	if res["budgetBreached"] != true || res["cancelRequested"] != true {
		t.Fatalf("usage over a money limit: %v", res)
	}
	if count(t, d, `SELECT count(*) FROM ai_budgets WHERE id = $1 AND breached_at IS NOT NULL`, budget["id"]) != 1 ||
		count(t, d, `SELECT count(*) FROM audit_events WHERE action = 'budget.breached' AND target_id = $1`, budget["id"]) != 1 {
		t.Fatal("the breach is recorded on the budget")
	}
}

// V4-8 M2: an agent's writes during a run that automation queued carry that automation
// run's depth, and an issue holds one unfinished run per profile and pipeline.
func TestAgentWritesCarryAutomationDepth(t *testing.T) {
	t.Parallel()
	d, owner, workspace, _, _ := bootServer(t, httpserver.Deps{})
	svc := tenancy.New(d.App)
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	botID, agent := agentToken(t, owner, workspace, "Triager", []string{"agent", "issues:write"}, eng)
	profile, _ := issueRequest(t, owner, 201, "POST", workspace+"/agent-profiles", fieldObject{"serviceIdentityId": botID, "displayName": "Triager",
		"avatarColor": "#993366", "capabilities": []string{"planning"}, "startApproval": false}, "", "")
	pipeline := publishedPipeline(t, owner, eng, "Triage", pipelineDef(stage("triage", "planning", nil, false, nil, nil)))
	r := rule(t, owner, eng+"/automations", "Triage updates", definition(map[string]any{"type": "issue.updated"}, []map[string]any{
		{"id": "queue", "type": "action", "action": map[string]any{"type": "agent.queue", "agentProfileId": profile["id"], "pipelineId": pipeline}},
	}, [3]string{"trigger", "queue", ""}))
	publish(t, owner, eng+"/automations/"+r["id"].(string), r["version"])
	issue, _ := issueRequest(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(eng), "title": "Loop"}, "", "l1")
	path := workspace + "/issues/" + issue["id"].(string)
	issueRequest(t, owner, 200, "PATCH", path, fieldObject{"title": "Loop once"}, fmt.Sprintf(`"%v"`, issue["version"]), "")
	drain(t, d, svc)
	var run string
	if err := d.Owner.QueryRow(t.Context(), `SELECT id FROM agent_runs WHERE issue_id = $1 AND automation_run_id IS NOT NULL AND state = 'ready'`, issue["id"]).Scan(&run); err != nil {
		t.Fatal(err)
	}
	claim(t, agent, workspace, run)
	current, _ := issueRequest(t, owner, 200, "GET", path, nil, "", "")
	issueRequest(t, agent, 200, "PATCH", path, fieldObject{"title": "Loop again"}, fmt.Sprintf(`"%v"`, current["version"]), "")
	drain(t, d, svc)
	if n := count(t, d, `SELECT count(*) FROM automation_runs a JOIN agent_runs r ON r.automation_run_id = a.causation_run
		WHERE r.id = $1 AND a.depth = 1 AND a.status = 'failed' AND a.error LIKE '%unfinished run%'`, run); n != 1 {
		t.Fatalf("the agent's write as a deeper, refused automation run: %d", n)
	}
	if n := count(t, d, `SELECT count(*) FROM agent_runs WHERE issue_id = $1`, issue["id"]); n != 1 {
		t.Fatalf("runs on the issue: %d", n)
	}
	if out, _ := issueRequest(t, owner, 409, "POST", path+"/agent-runs", fieldObject{"pipelineId": pipeline, "agentProfileId": profile["id"]}, "", ""); out["code"] != "run_active" {
		t.Fatalf("queue with an unfinished run: %v", out)
	}
}

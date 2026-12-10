//go:build integration

package httpserver_test

import (
	"context"
	"strings"
	"testing"
	"time"

	"schoty/internal/httpserver"
	"schoty/internal/tenancy"
)

// agentProfileFixture creates a service identity with a contributor grant on each project,
// an agent-scoped token and a profile; it returns the profile, the token client and the
// grant ids.
func agentProfileFixture(t *testing.T, owner *client, workspace, name string, capabilities []string, startApproval bool, projects ...string) (map[string]any, *client, []string) {
	t.Helper()
	bot, _ := issueRequest(t, owner, 201, "POST", workspace+"/service-identities", fieldObject{"name": name}, "", "")
	id := bot["id"].(string)
	var grants []string
	for _, p := range projects {
		grants = append(grants, grantFixture(t, owner, p, "userId", id, "contributor"))
	}
	tok, _ := issueRequest(t, owner, 201, "POST", workspace+"/service-identities/"+id+"/tokens", fieldObject{"name": name, "scopes": []string{"agent"}}, "", "")
	profile, _ := issueRequest(t, owner, 201, "POST", workspace+"/agent-profiles", fieldObject{"serviceIdentityId": id, "displayName": name, "avatarColor": "#336699",
		"capabilities": capabilities, "startApproval": startApproval}, "", "")
	return profile, &client{t: t, srv: owner.srv, bearer: tok["secret"].(string)}, grants
}

// V4-3 review fixes (ADR 0046): moved issues, requeue and stale approvals, amount caps,
// redaction, replays after completion and lost project access.
func TestAgentRunReviewFixes(t *testing.T) {
	d, owner, workspace, _, _ := bootServer(t, httpserver.Deps{})
	svc := tenancy.New(d.App)
	team := createTeamFixture(t, owner, workspace, "eng", "Engineering")
	eng := createProjectFixture(t, owner, workspace, team, "eng", "ENG", "Engineering")
	ops := createProjectFixture(t, owner, workspace, team, "ops", "OPS", "Operations")
	dev, devID := registerWorkspaceMember(t, owner, workspace, "dev@example.com", "member")
	grantFixture(t, owner, eng, "userId", devID, "contributor")
	opsDev, opsDevID := registerWorkspaceMember(t, owner, workspace, "ops@example.com", "member")
	grantFixture(t, owner, ops, "userId", opsDevID, "contributor")

	triager, triagerAgent, _ := agentProfileFixture(t, owner, workspace, "Triager", []string{"planning"}, false, eng, ops)
	coder, _, _ := agentProfileFixture(t, owner, workspace, "Coder", []string{"planning"}, true, eng)
	gate, gateAgent, gateGrants := agentProfileFixture(t, owner, workspace, "Gate", []string{"coding"}, false, eng)
	triage := publishedPipeline(t, owner, eng, "Triage", pipelineDef(stage("triage", "planning", nil, false, nil, nil)))
	gated := publishedPipeline(t, owner, eng, "Gated", pipelineDef(stage("code", "coding", nil, true, nil, nil)))
	newIssue := func(title, key string) string {
		i, _ := issueRequest(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(eng), "title": title}, "", key)
		return i["id"].(string)
	}
	queue := func(c *client, issue, pipeline string, profile map[string]any, extra fieldObject) map[string]any {
		body := fieldObject{"pipelineId": pipeline, "agentProfileId": profile["id"]}
		for k, v := range extra {
			body[k] = v
		}
		r, _ := issueRequest(t, c, 201, "POST", workspace+"/issues/"+issue+"/agent-runs", body, "", "")
		return r
	}
	runs := workspace + "/agent-runs/"

	// F1: moving an issue moves its runs and approvals; access follows the issue's project.
	moved := newIssue("Moves to ops", "m1")
	held := queue(dev, moved, triage, triager, nil)["id"].(string)
	lh := claim(t, triagerAgent, workspace, held)
	gatedRun := queue(dev, moved, triage, coder, nil)
	if gatedRun["state"] != "queued" {
		t.Fatalf("start approval: %v", gatedRun)
	}
	issueRequest(t, owner, 200, "POST", workspace+"/issues/"+moved+"/move", fieldObject{"projectId": leafID(ops)}, `"1"`, "mv1")
	issueRequest(t, dev, 404, "GET", runs+held, nil, "", "")
	issueRequest(t, dev, 404, "GET", runs+held+"/events?limit=10", nil, "", "")
	if list, _ := issueRequest(t, dev, 200, "GET", workspace+"/agent-runs?issueId="+moved, nil, "", ""); len(list["items"].([]any)) != 0 {
		t.Fatalf("old project's reader lists moved runs: %v", list)
	}
	if list, _ := issueRequest(t, dev, 200, "GET", workspace+"/approvals", nil, "", ""); len(list["items"].([]any)) != 0 {
		t.Fatalf("old project's contributor lists moved approvals: %v", list)
	}
	if r := runState(t, opsDev, workspace, held); r["projectId"] != leafID(ops) || r["state"] != "leased" || !strings.HasPrefix(r["issueKey"].(string), "OPS-") {
		t.Fatalf("moved run for the new project: %v", r)
	}
	if r := runState(t, opsDev, workspace, gatedRun["id"].(string)); r["state"] != "canceled" || r["approvals"].([]any)[0].(map[string]any)["state"] != "canceled" {
		t.Fatalf("run whose agent cannot edit the new project: %v", r)
	}
	if count(t, d, `SELECT count(*) FROM agent_approvals WHERE run_id = $1 AND project_id = $2`, gatedRun["id"], leafID(ops)) != 1 ||
		count(t, d, `SELECT count(*) FROM audit_events WHERE action = 'agent_run.moved'`) != 2 {
		t.Fatal("approvals moved and runs audited")
	}
	issueRequest(t, triagerAgent, 200, "POST", runs+held+"/heartbeat", lh.with(fieldObject{}), "", "")
	issueRequest(t, triagerAgent, 200, "GET", runs+held+"/pipeline", nil, "", "")

	// F2 and F5: an expired lease cancels the pending approval; requeue cancels stale ones;
	// only an approval of the current claim moves the run.
	gi := newIssue("Gated work", "g1")
	g := queue(dev, gi, gated, gate, nil)["id"].(string)
	lg := claim(t, gateAgent, workspace, g)
	a1, _ := issueRequest(t, gateAgent, 201, "POST", runs+g+"/approval-requests", lg.with(fieldObject{"kind": "stage", "stageId": "code", "summary": "Go"}), "", "")
	if _, err := d.Owner.Exec(t.Context(), `UPDATE agent_runs SET lease_expires_at = now() - interval '1 second' WHERE id = $1`, g); err != nil {
		t.Fatal(err)
	}
	if err := svc.ReapAgentRuns(t.Context()); err != nil {
		t.Fatal(err)
	}
	if count(t, d, `SELECT count(*) FROM agent_approvals WHERE id = $1 AND state = 'canceled'`, a1["id"]) != 1 {
		t.Fatal("leaving waiting_approval for unknown cancels the pending approval")
	}
	// A pending approval left by an older server must not block the requeued run.
	if _, err := d.Owner.Exec(t.Context(), `UPDATE agent_approvals SET state = 'pending' WHERE id = $1`, a1["id"]); err != nil {
		t.Fatal(err)
	}
	if r, _ := issueRequest(t, dev, 200, "POST", runs+g+"/requeue", nil, "", ""); r["state"] != "ready" {
		t.Fatalf("requeue: %v", r)
	}
	if count(t, d, `SELECT count(*) FROM agent_approvals WHERE id = $1 AND state = 'canceled'`, a1["id"]) != 1 {
		t.Fatal("requeue cancels the old claim's pending approval")
	}
	lg = claim(t, gateAgent, workspace, g)
	a2, _ := issueRequest(t, gateAgent, 201, "POST", runs+g+"/approval-requests", lg.with(fieldObject{"kind": "stage", "stageId": "code", "summary": "Go"}), "", "")
	if _, err := d.Owner.Exec(t.Context(), `UPDATE agent_approvals SET created_at = now() - interval '1 hour' WHERE id = $1`, a2["id"]); err != nil {
		t.Fatal(err)
	}
	issueRequest(t, dev, 200, "POST", workspace+"/approvals/"+a2["id"].(string)+"/reject", fieldObject{}, "", "")
	if s := runState(t, dev, workspace, g)["state"]; s != "waiting_approval" {
		t.Fatalf("an approval of an older claim does not fail the run: %v", s)
	}
	if _, err := d.Owner.Exec(t.Context(), `UPDATE agent_approvals SET state = 'pending', decided_by = NULL, decided_at = NULL, created_at = now() WHERE id = $1`, a2["id"]); err != nil {
		t.Fatal(err)
	}
	if c, _ := issueRequest(t, dev, 200, "POST", runs+g+"/cancel", nil, "", ""); c["state"] != "cancel_requested" ||
		count(t, d, `SELECT count(*) FROM agent_approvals WHERE id = $1 AND state = 'canceled'`, a2["id"]) != 1 {
		t.Fatalf("cancel request cancels the pending approval: %v", c)
	}
	if _, err := d.Owner.Exec(t.Context(), `UPDATE agent_approvals SET state = 'pending', expires_at = now() - interval '1 second' WHERE id = $1`, a2["id"]); err != nil {
		t.Fatal(err)
	}
	before := count(t, d, `SELECT count(*) FROM notifications WHERE recipient_id = $1`, devID)
	if err := svc.ReapAgentRuns(t.Context()); err != nil {
		t.Fatal(err)
	}
	if s := runState(t, dev, workspace, g)["state"]; s != "cancel_requested" || count(t, d, `SELECT count(*) FROM notifications WHERE recipient_id = $1`, devID) != before {
		t.Fatalf("an expired approval of a run that did not fail notifies nothing: %v", s)
	}
	issueRequest(t, gateAgent, 200, "POST", runs+g+"/complete", lg.with(fieldObject{"outcome": "canceled"}), "", "")

	// F3: amounts are capped (422 and CHECK) and spend sums cannot overflow.
	big := int64(1_000_000_000_001)
	ci := newIssue("Caps", "c1")
	issueRequest(t, dev, 422, "POST", workspace+"/issues/"+ci+"/agent-runs", fieldObject{"pipelineId": triage, "agentProfileId": triager["id"],
		"budgetEstimate": fieldObject{"tokens": big}}, "", "")
	if _, err := d.Owner.Exec(t.Context(), `INSERT INTO ai_reservations (workspace_id, subject_kind, subject_id, project_id, currency, estimate_minor, estimate_tokens)
		VALUES ($1, 'model_invocation', uuidv7(), $2, 'USD', 0, 9000000000000000000), ($1, 'model_invocation', uuidv7(), $2, 'USD', 0, 9000000000000000000)`,
		leafID(workspace), leafID(eng)); err != nil {
		t.Fatal(err)
	}
	issueRequest(t, owner, 201, "POST", workspace+"/budgets", fieldObject{"scope": "project", "scopeId": leafID(eng), "period": "total", "limitTokens": 1000, "currency": "USD"}, "", "")
	if out, _ := issueRequest(t, dev, 402, "POST", workspace+"/issues/"+ci+"/agent-runs", fieldObject{"pipelineId": triage, "agentProfileId": triager["id"]}, "", ""); out["code"] != "budget_exceeded" {
		t.Fatalf("overflowing spend: %v", out)
	}
	if _, err := d.Owner.Exec(t.Context(), `DELETE FROM ai_reservations WHERE subject_kind = 'model_invocation'`); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Owner.Exec(t.Context(), `DELETE FROM ai_budgets`); err != nil {
		t.Fatal(err)
	}
	issueRequest(t, triagerAgent, 200, "POST", runs+held+"/complete", lh.with(fieldObject{"outcome": "canceled"}), "", "")
	cr := queue(dev, ci, triage, triager, nil)["id"].(string)
	lc := claim(t, triagerAgent, workspace, cr)
	issueRequest(t, triagerAgent, 422, "POST", runs+cr+"/usage", lc.with(fieldObject{"usageId": "u1", "inputTokens": big, "outputTokens": 0}), "", "")
	issueRequest(t, triagerAgent, 422, "POST", runs+cr+"/usage", lc.with(fieldObject{"usageId": "u1", "inputTokens": 1, "outputTokens": 0, "costMinor": big, "currency": "USD"}), "", "")
	// Usage with an unknown cost leaves the money estimate as it is (LEAST ignores NULL).
	issueRequest(t, triagerAgent, 200, "POST", runs+cr+"/usage", lc.with(fieldObject{"usageId": "u0", "inputTokens": 10, "outputTokens": 5}), "", "")
	if n := count(t, d, `SELECT count(*) FROM ai_reservations r JOIN agent_runs a ON a.reservation_id = r.id WHERE a.id = $1 AND r.estimate_minor = 0`, cr); n != 1 {
		t.Fatal("unknown cost grew the money estimate")
	}
	if _, err := d.Owner.Exec(t.Context(), `INSERT INTO agent_run_usage (workspace_id, run_id, usage_id, reservation_id, input_tokens, output_tokens)
		SELECT $1, $2, 'x', reservation_id, $3, 0 FROM agent_runs WHERE id = $2`,
		leafID(workspace), cr, big); err == nil || !strings.Contains(err.Error(), "agent_run_usage_cap") {
		t.Fatalf("usage cap constraint: %v", err)
	}

	// F4 and F6: labels, URLs, payloads and outputs are redacted; NUL is refused; long
	// redacted messages are truncated, not a 500.
	secret := "token=s3cr3tvalue"
	ev, _ := issueRequest(t, triagerAgent, 200, "POST", runs+cr+"/events", lc.with(fieldObject{"seq": 1, "stageId": "triage", "stageState": "running",
		"message":     strings.Repeat("a", 1988) + " password=ab",
		"artifacts":   []fieldObject{{"kind": "log", "url": "https://ci.example.com/log?token=abc#frag", "label": "Log " + secret}},
		"pullRequest": fieldObject{"url": "https://github.com/acme/app/pull/7?access_token=abc", "number": 7}}), "", "")
	if raw := mustJSON(t, ev); strings.Contains(raw, "s3cr3t") || strings.Contains(raw, "abc") || len([]rune(ev["message"].(string))) != 2000 {
		t.Fatalf("event not redacted: %s", raw)
	}
	if r := runState(t, dev, workspace, cr); r["pullRequestUrl"] != "https://github.com/acme/app/pull/7" {
		t.Fatalf("pull request url keeps its query: %v", r["pullRequestUrl"])
	}
	issueRequest(t, triagerAgent, 422, "POST", runs+cr+"/events", lc.with(fieldObject{"seq": 2, "artifacts": []fieldObject{{"kind": "log", "url": "https://x.example.com", "label": "a\x00b"}}}), "", "")
	issueRequest(t, triagerAgent, 422, "POST", runs+cr+"/approval-requests", lc.with(fieldObject{"kind": "custom", "summary": "s", "payload": fieldObject{"k": "a\x00"}}), "", "")
	ap, _ := issueRequest(t, triagerAgent, 201, "POST", runs+cr+"/approval-requests", lc.with(fieldObject{"kind": "custom", "summary": "Deploy",
		"payload": fieldObject{"env": []any{fieldObject{"note": "use " + secret}}, "n": 3}}), "", "")
	if raw := mustJSON(t, ap); strings.Contains(raw, "s3cr3t") || !strings.Contains(raw, "[redacted]") {
		t.Fatalf("approval payload not redacted: %s", raw)
	}
	issueRequest(t, dev, 200, "POST", workspace+"/approvals/"+ap["id"].(string)+"/approve", fieldObject{}, "", "")
	issueRequest(t, triagerAgent, 200, "POST", runs+cr+"/events", lc.with(fieldObject{"seq": 2, "stageId": "triage", "stageState": "succeeded"}), "", "")
	issueRequest(t, triagerAgent, 422, "POST", runs+cr+"/complete", lc.with(fieldObject{"outcome": "succeeded", "outputs": fieldObject{"k": "\x00"}}), "", "")
	completion := lc.with(fieldObject{"outcome": "succeeded", "outputs": fieldObject{"summary": "done " + secret}})
	done, _ := issueRequest(t, triagerAgent, 200, "POST", runs+cr+"/complete", completion, "", "")
	if raw := mustJSON(t, done["outputs"]); strings.Contains(raw, "s3cr3t") {
		t.Fatalf("outputs not redacted: %s", raw)
	}

	// F7: replays of an event or of the identical completion after the run ended.
	issueRequest(t, triagerAgent, 200, "POST", runs+cr+"/events", lc.with(fieldObject{"seq": 2, "stageId": "triage", "stageState": "succeeded"}), "", "")
	if again, _ := issueRequest(t, triagerAgent, 200, "POST", runs+cr+"/complete", completion, "", ""); again["state"] != "succeeded" {
		t.Fatalf("completion replay: %v", again)
	}
	if out, _ := issueRequest(t, triagerAgent, 409, "POST", runs+cr+"/complete", lc.with(fieldObject{"outcome": "failed"}), "", ""); out["code"] != "run_not_active" {
		t.Fatalf("different completion: %v", out)
	}
	if out, _ := issueRequest(t, triagerAgent, 409, "POST", runs+cr+"/events", lc.with(fieldObject{"seq": 3}), "", ""); out["code"] != "run_not_active" {
		t.Fatalf("new event after completion: %v", out)
	}

	// Adapter gaps: claim and pipeline carry the run's currency; heartbeats report the latest
	// approval of the current claim; a running stage may end canceled.
	ai := newIssue("Adapter", "ad1")
	ar := queue(dev, ai, gated, gate, fieldObject{"budgetEstimate": fieldObject{"currency": "EUR"}})["id"].(string)
	claimed, _ := issueRequest(t, gateAgent, 200, "POST", runs+ar+"/claim", nil, "", "")
	la := lease{claimed["fence"].(float64), claimed["leaseSecret"].(string)}
	snapshot, _ := issueRequest(t, gateAgent, 200, "GET", runs+ar+"/pipeline", nil, "", "")
	if claimed["currency"] != "EUR" || snapshot["currency"] != "EUR" {
		t.Fatalf("run currency: %v %v", claimed["currency"], snapshot["currency"])
	}
	if beat, _ := issueRequest(t, gateAgent, 200, "POST", runs+ar+"/heartbeat", la.with(fieldObject{}), "", ""); beat["approval"] != nil {
		t.Fatalf("no approval yet: %v", beat)
	}
	sa, _ := issueRequest(t, gateAgent, 201, "POST", runs+ar+"/approval-requests", la.with(fieldObject{"kind": "stage", "stageId": "code", "summary": "Go"}), "", "")
	beat, _ := issueRequest(t, gateAgent, 200, "POST", runs+ar+"/heartbeat", la.with(fieldObject{}), "", "")
	if a, _ := beat["approval"].(map[string]any); a["id"] != sa["id"] || a["state"] != "pending" || a["stageId"] != "code" || a["kind"] != "stage" {
		t.Fatalf("pending approval in heartbeat: %v", beat)
	}
	issueRequest(t, dev, 200, "POST", workspace+"/approvals/"+sa["id"].(string)+"/approve", fieldObject{}, "", "")
	if beat, _ := issueRequest(t, gateAgent, 200, "POST", runs+ar+"/heartbeat", la.with(fieldObject{}), "", ""); beat["approval"].(map[string]any)["state"] != "approved" || beat["state"] != "running" {
		t.Fatalf("approved in heartbeat: %v", beat)
	}
	issueRequest(t, gateAgent, 200, "POST", runs+ar+"/events", la.with(fieldObject{"seq": 1, "stageId": "code", "stageState": "running"}), "", "")
	issueRequest(t, dev, 200, "POST", runs+ar+"/cancel", nil, "", "")
	issueRequest(t, gateAgent, 200, "POST", runs+ar+"/events", la.with(fieldObject{"seq": 2, "stageId": "code", "stageState": "canceled", "message": "Stopped"}), "", "")
	if c, _ := issueRequest(t, gateAgent, 200, "POST", runs+ar+"/complete", la.with(fieldObject{"outcome": "canceled"}), "", ""); c["stages"].([]any)[0].(map[string]any)["state"] != "canceled" {
		t.Fatalf("canceled stage: %v", c["stages"])
	}

	// F9: losing project access after the claim requests cancellation.
	li := newIssue("Access", "l1")
	lr := queue(dev, li, gated, gate, nil)["id"].(string)
	ll := claim(t, gateAgent, workspace, lr)
	workspaceRequest(t, owner, 204, "DELETE", eng+"/grants/"+gateGrants[0], nil, workspacePrecondition(workspaceVersion(t, owner, eng)))
	if beat, _ := issueRequest(t, gateAgent, 200, "POST", runs+lr+"/heartbeat", ll.with(fieldObject{}), "", ""); beat["cancelRequested"] != true || beat["state"] != "cancel_requested" {
		t.Fatalf("heartbeat after access loss: %v", beat)
	}
	if count(t, d, `SELECT count(*) FROM audit_events WHERE action = 'agent_run.access_lost' AND target_id = $1`, lr) != 1 {
		t.Fatal("access loss audited")
	}
	issueRequest(t, gateAgent, 403, "POST", runs+lr+"/events", ll.with(fieldObject{"seq": 1, "message": "still here"}), "", "")
	issueRequest(t, gateAgent, 403, "POST", runs+lr+"/complete", ll.with(fieldObject{"outcome": "succeeded"}), "", "")
	if c, _ := issueRequest(t, gateAgent, 200, "POST", runs+lr+"/complete", ll.with(fieldObject{"outcome": "canceled"}), "", ""); c["state"] != "canceled" {
		t.Fatalf("cancel acknowledged: %v", c)
	}
}

// A decision checked against the old project while a move of the run is in flight is
// rechecked against the project the locked approval is in (V9 OB-1).
func TestApprovalDecisionRechecksProjectAfterLock(t *testing.T) {
	d, owner, workspace, _, _ := bootServer(t, httpserver.Deps{})
	team := createTeamFixture(t, owner, workspace, "eng", "Engineering")
	eng := createProjectFixture(t, owner, workspace, team, "eng", "ENG", "Engineering")
	ops := createProjectFixture(t, owner, workspace, team, "ops", "OPS", "Operations")
	dev, devID := registerWorkspaceMember(t, owner, workspace, "dev@example.com", "member")
	grantFixture(t, owner, eng, "userId", devID, "contributor")
	coder, _, _ := agentProfileFixture(t, owner, workspace, "Coder", []string{"planning"}, true, eng, ops)
	triage := publishedPipeline(t, owner, eng, "Triage", pipelineDef(stage("triage", "planning", nil, false, nil, nil)))
	issue, _ := issueRequest(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(eng), "title": "Gated"}, "", "i1")
	run, _ := issueRequest(t, dev, 201, "POST", workspace+"/issues/"+issue["id"].(string)+"/agent-runs",
		fieldObject{"pipelineId": triage, "agentProfileId": coder["id"]}, "", "")
	var approval string
	if err := d.Owner.QueryRow(t.Context(), `SELECT id::text FROM agent_approvals WHERE run_id = $1 AND state = 'pending'`, run["id"]).Scan(&approval); err != nil {
		t.Fatal(err)
	}

	// The move holds the run's row lock until it commits.
	tx, err := d.Owner.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	if _, err := tx.Exec(t.Context(), `UPDATE agent_runs SET project_id = $2 WHERE id = $1`, run["id"], leafID(ops)); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(t.Context(), `UPDATE agent_approvals SET project_id = $2 WHERE run_id = $1`, run["id"], leafID(ops)); err != nil {
		t.Fatal(err)
	}
	status := make(chan int, 1)
	go func() {
		code, _, _ := dev.do("POST", workspace+"/approvals/"+approval+"/approve", "{}", map[string]string{"Origin": origin})
		status <- code
	}()
	deadline := time.Now().Add(10 * time.Second)
	for count(t, d, `SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`) == 0 {
		select {
		case code := <-status:
			t.Fatalf("the decision answered %d without waiting for the run lock", code)
		default:
		}
		if time.Now().After(deadline) {
			t.Fatal("the decision did not wait for the run lock")
		}
		time.Sleep(20 * time.Millisecond)
	}
	if err := tx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	if code := <-status; code != 404 && code != 403 {
		t.Fatalf("decision by a contributor of the old project only: %d", code)
	}
	if count(t, d, `SELECT count(*) FROM agent_approvals WHERE id = $1 AND state = 'pending'`, approval) != 1 {
		t.Fatal("approval decided after the move")
	}
}

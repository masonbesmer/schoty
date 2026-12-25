//go:build integration

package httpserver_test

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"strings"
	"sync"
	"testing"

	"schoty/internal/httpserver"
	"schoty/internal/tenancy"
)

// agentToken creates a service identity, grants it a role on the projects and returns its
// id and a token with the scopes.
func agentToken(t *testing.T, owner *client, workspace, name string, scopes []string, grants ...string) (string, *client) {
	t.Helper()
	bot, _ := issueRequest(t, owner, 201, "POST", workspace+"/service-identities", fieldObject{"name": name}, "", "")
	id := bot["id"].(string)
	for _, project := range grants {
		grantFixture(t, owner, project, id, "contributor")
	}
	tok, _ := issueRequest(t, owner, 201, "POST", workspace+"/service-identities/"+id+"/tokens", fieldObject{"name": name, "scopes": scopes}, "", "")
	return id, &client{t: t, srv: owner.srv, bearer: tok["secret"].(string)}
}

func stage(id, capability string, needs []string, approval bool, inputs, outputs []map[string]any) map[string]any {
	if needs == nil {
		needs = []string{}
	}
	if inputs == nil {
		inputs = []map[string]any{}
	}
	if outputs == nil {
		outputs = []map[string]any{}
	}
	return map[string]any{"id": id, "name": strings.ToUpper(id[:1]) + id[1:], "capability": capability, "needs": needs, "timeoutSeconds": 600,
		"approval": approval, "retries": 1, "inputs": inputs, "outputs": outputs}
}

func pipelineDef(stages ...map[string]any) map[string]any {
	return map[string]any{"schemaVersion": 1, "stages": stages}
}

// publishedPipeline creates and publishes a pipeline and returns its id.
func publishedPipeline(t *testing.T, c *client, project, name string, def map[string]any) string {
	t.Helper()
	p, _ := issueRequest(t, c, 201, "POST", project+"/pipelines", fieldObject{"name": name, "draft": def}, "", "")
	issueRequest(t, c, 200, "POST", project+"/pipelines/"+p["id"].(string)+"/publish", nil, fmt.Sprintf(`"%v"`, p["version"]), "")
	return p["id"].(string)
}

type lease struct {
	fence  float64
	secret string
}

func (l lease) with(body fieldObject) fieldObject {
	body["fence"], body["leaseSecret"] = l.fence, l.secret
	return body
}

func claim(t *testing.T, agent *client, workspace, run string) lease {
	t.Helper()
	out, _ := issueRequest(t, agent, 200, "POST", workspace+"/agent-runs/"+run+"/claim", nil, "", "")
	return lease{out["fence"].(float64), out["leaseSecret"].(string)}
}

func runState(t *testing.T, c *client, workspace, run string) map[string]any {
	t.Helper()
	out, _ := issueRequest(t, c, 200, "GET", workspace+"/agent-runs/"+run, nil, "", "")
	return out
}

// Agent profiles, pipelines, runs, the agent protocol and approvals (V4-3, ADR 0046).
func TestAgentProfilesPipelinesRunsAndApprovals(t *testing.T) {
	d, owner, workspace, workspaceB, _ := bootServer(t, httpserver.Deps{})
	svc := tenancy.New(d.App)
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	ops := createProjectFixture(t, owner, workspace, "ops", "OPS", "Operations")
	dev, devID := registerWorkspaceMember(t, owner, workspace, "dev@example.com", "member")
	grantFixture(t, owner, eng, devID, "contributor")
	lead, leadID := registerWorkspaceMember(t, owner, workspace, "lead@example.com", "member")
	grantFixture(t, owner, eng, leadID, "manager")
	watcher, watcherID := registerWorkspaceMember(t, owner, workspace, "watcher@example.com", "member")
	grantFixture(t, owner, eng, watcherID, "viewer")

	coderID, coder := agentToken(t, owner, workspace, "Coder", []string{"agent"}, eng)
	_, coderIssues := agentToken(t, owner, workspace, "Coder issues", []string{"issues:read"}, eng)
	triagerID, triager := agentToken(t, owner, workspace, "Triager", []string{"agent"}, eng)
	strangerID, _ := agentToken(t, owner, workspace, "Stranger", []string{"agent"}) // no project grant

	// Profiles: workspace administrators manage them; every member reads them.
	profiles := workspace + "/agent-profiles"
	issueRequest(t, dev, 403, "POST", profiles, fieldObject{"serviceIdentityId": coderID, "displayName": "Coder", "avatarColor": "#336699", "capabilities": []string{"coding"}}, "", "")
	issueRequest(t, owner, 422, "POST", profiles, fieldObject{"serviceIdentityId": coderID, "displayName": "Coder", "avatarColor": "blue", "capabilities": []string{"coding"}}, "", "")
	issueRequest(t, owner, 422, "POST", profiles, fieldObject{"serviceIdentityId": devID, "displayName": "Person", "avatarColor": "#336699", "capabilities": []string{}}, "", "")
	coderProfile, _ := issueRequest(t, owner, 201, "POST", profiles, fieldObject{"serviceIdentityId": coderID, "displayName": "Coder", "avatarColor": "#336699",
		"capabilities": []string{"planning", "coding"}, "harness": "claude-code"}, "", "")
	if coderProfile["startApproval"] != true || coderProfile["concurrency"] != 1.0 || coderProfile["enabled"] != true {
		t.Fatalf("profile defaults: %v", coderProfile)
	}
	issueRequest(t, owner, 409, "POST", profiles, fieldObject{"serviceIdentityId": coderID, "displayName": "Again", "avatarColor": "#336699", "capabilities": []string{}}, "", "")
	triagerProfile, _ := issueRequest(t, owner, 201, "POST", profiles, fieldObject{"serviceIdentityId": triagerID, "displayName": "Triager", "avatarColor": "#993366",
		"capabilities": []string{"planning"}, "startApproval": false}, "", "")
	strangerProfile, _ := issueRequest(t, owner, 201, "POST", profiles, fieldObject{"serviceIdentityId": strangerID, "displayName": "Stranger", "avatarColor": "#000000",
		"capabilities": []string{"planning", "coding"}, "startApproval": false}, "", "")
	if list, _ := issueRequest(t, dev, 200, "GET", profiles, nil, "", ""); len(list["items"].([]any)) != 3 {
		t.Fatalf("profiles: %v", list)
	}

	// Pipelines: managers create and publish, contributors read, viewers neither.
	pipelines := eng + "/pipelines"
	codeDef := pipelineDef(
		stage("plan", "planning", nil, false, []map[string]any{{"name": "title", "from": "issue.title"}}, []map[string]any{{"name": "plan", "type": "string"}}),
		stage("code", "coding", []string{"plan"}, true, []map[string]any{{"name": "plan", "from": "plan.plan"}}, []map[string]any{{"name": "pr", "type": "pull_request"}}))
	issueRequest(t, dev, 403, "POST", pipelines, fieldObject{"name": "Code", "draft": codeDef}, "", "")
	issueRequest(t, watcher, 403, "GET", pipelines, nil, "", "")
	cyclic := pipelineDef(stage("a", "coding", []string{"b"}, false, nil, nil), stage("b", "coding", []string{"a"}, false, nil, nil))
	draft, _ := issueRequest(t, lead, 201, "POST", pipelines, fieldObject{"name": "Code", "draft": cyclic}, "", "")
	codePath := pipelines + "/" + draft["id"].(string)
	if len(draft["draftProblems"].([]any)) == 0 {
		t.Fatalf("cyclic draft problems: %v", draft)
	}
	if out, _ := issueRequest(t, lead, 422, "POST", codePath+"/publish", nil, `"1"`, ""); out["code"] != "invalid_pipeline" {
		t.Fatalf("publish invalid: %v", out)
	}
	issueRequest(t, lead, 200, "PUT", codePath, fieldObject{"name": "Code", "draft": codeDef}, `"1"`, "")
	v1, _ := issueRequest(t, lead, 200, "POST", codePath+"/publish", nil, `"2"`, "")
	renamed := pipelineDef(stage("plan", "planning", nil, false, nil, []map[string]any{{"name": "plan", "type": "string"}}),
		stage("code", "coding", []string{"plan"}, true, nil, []map[string]any{{"name": "pr", "type": "pull_request"}}), stage("review", "planning", []string{"code"}, false, nil, nil))
	issueRequest(t, lead, 200, "PUT", codePath, fieldObject{"name": "Code", "draft": renamed}, fmt.Sprintf(`"%v"`, v1["version"]), "")
	versions, _ := issueRequest(t, dev, 200, "GET", codePath+"/versions", nil, "", "")
	if items := versions["items"].([]any); len(items) != 1 || len(items[0].(map[string]any)["definition"].(map[string]any)["stages"].([]any)) != 2 {
		t.Fatalf("versions keep the published definition: %v", versions)
	}
	if _, err := d.App.Exec(t.Context(), `UPDATE pipeline_versions SET definition = '{}'`); err == nil || !strings.Contains(err.Error(), "permission denied") {
		t.Fatalf("published versions are immutable for the application role: %v", err)
	}
	codePipeline := draft["id"].(string)
	triage := publishedPipeline(t, lead, eng, "Triage", pipelineDef(stage("triage", "planning", nil, false, nil, nil)))
	opsPipeline := publishedPipeline(t, owner, ops, "Ops", pipelineDef(stage("triage", "planning", nil, false, nil, nil)))

	issue, _ := issueRequest(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(eng), "title": "Login fails on Safari"}, "", "i1")
	issueID := issue["id"].(string)
	opsIssue, _ := issueRequest(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(ops), "title": "Ops only"}, "", "i2")
	queue := workspace + "/issues/" + issueID + "/agent-runs"
	runBody := func(pipeline string, profile map[string]any) fieldObject {
		return fieldObject{"pipelineId": pipeline, "agentProfileId": profile["id"]}
	}

	// Queueing needs a contributor and an eligible agent.
	issueRequest(t, watcher, 403, "POST", queue, runBody(codePipeline, coderProfile), "", "")
	issueRequest(t, owner, 404, "POST", strings.Replace(queue, workspace, workspaceB, 1), runBody(codePipeline, coderProfile), "", "")
	issueRequest(t, dev, 404, "POST", workspace+"/issues/"+opsIssue["id"].(string)+"/agent-runs", runBody(opsPipeline, triagerProfile), "", "")
	for body, code := range map[string]fieldObject{
		"no_project_access":  runBody(codePipeline, strangerProfile),
		"missing_capability": runBody(codePipeline, triagerProfile),
		"not_found":          runBody(opsPipeline, triagerProfile),
	} {
		if out, _ := issueRequest(t, dev, 422, "POST", queue, code, "", ""); !strings.Contains(mustJSON(t, out), body) {
			t.Fatalf("%s: %v", body, out)
		}
	}
	// The refusal names what the agent lacks (A11-7).
	if out, _ := issueRequest(t, dev, 422, "POST", queue, runBody(codePipeline, triagerProfile), "", ""); !strings.Contains(fmt.Sprint(out["fieldErrors"]), "capability this pipeline needs") {
		t.Fatalf("missing capability title: %v", out)
	}
	if out, _ := issueRequest(t, dev, 422, "POST", queue, runBody(codePipeline, strangerProfile), "", ""); !strings.Contains(fmt.Sprint(out["fieldErrors"]), "needs Contributor access to this project") {
		t.Fatalf("missing access: %v", out)
	}
	budget, _ := issueRequest(t, owner, 201, "POST", workspace+"/budgets", fieldObject{"scope": "project", "scopeId": leafID(eng), "period": "total",
		"limitTokens": 1000, "currency": "USD"}, "", "")
	over := runBody(codePipeline, coderProfile)
	over["budgetEstimate"] = fieldObject{"tokens": 5000}
	if out, _ := issueRequest(t, dev, 402, "POST", queue, over, "", ""); out["code"] != "budget_exceeded" || out["budgetId"] != budget["id"] ||
		out["title"] != "This project's total token budget has no room for this run. A workspace admin can raise it in Settings › Budgets." {
		t.Fatalf("budget: %v", out)
	}
	body := runBody(codePipeline, coderProfile)
	body["budgetEstimate"] = fieldObject{"tokens": 100}
	run1, _ := issueRequest(t, dev, 201, "POST", queue, body, "", "")
	run1ID := run1["id"].(string)
	approvals := run1["approvals"].([]any)
	if run1["state"] != "queued" || len(approvals) != 1 || approvals[0].(map[string]any)["kind"] != "start" || run1["pipelineVersion"] != 1.0 {
		t.Fatalf("queued run: %v", run1)
	}
	startApproval := approvals[0].(map[string]any)["id"].(string)

	// The start approval gates the run: it is not offered or claimable until approved.
	ready, _ := issueRequest(t, coder, 200, "GET", workspace+"/agent-runs?state=ready", nil, "", "")
	if len(ready["items"].([]any)) != 0 {
		t.Fatalf("ready before approval: %v", ready)
	}
	issueRequest(t, coder, 409, "POST", workspace+"/agent-runs/"+run1ID+"/claim", nil, "", "")
	if out, _ := issueRequest(t, coder, 403, "POST", workspace+"/approvals/"+startApproval+"/approve", fieldObject{}, "", ""); out["code"] != "token_not_allowed" {
		t.Fatalf("agent approving: %v", out)
	}
	issueRequest(t, watcher, 403, "POST", workspace+"/approvals/"+startApproval+"/approve", fieldObject{}, "", "")
	pending, _ := issueRequest(t, dev, 200, "GET", workspace+"/approvals?state=pending", nil, "", "")
	if items := pending["items"].([]any); len(items) != 1 || items[0].(map[string]any)["payloadHash"] == "" {
		t.Fatalf("pending approvals: %v", pending)
	}
	if list, _ := issueRequest(t, watcher, 200, "GET", workspace+"/approvals?state=pending", nil, "", ""); len(list["items"].([]any)) != 0 {
		t.Fatalf("viewers do not see approvals: %v", list)
	}
	issueRequest(t, dev, 200, "POST", workspace+"/approvals/"+startApproval+"/approve", fieldObject{"comment": "Go ahead"}, "", "")
	issueRequest(t, dev, 409, "POST", workspace+"/approvals/"+startApproval+"/approve", fieldObject{}, "", "")
	if s := runState(t, watcher, workspace, run1ID)["state"]; s != "ready" {
		t.Fatalf("after start approval: %v", s)
	}
	ready, _ = issueRequest(t, coder, 200, "GET", workspace+"/agent-runs?state=ready", nil, "", "")
	if items := ready["items"].([]any); len(items) != 1 || items[0].(map[string]any)["id"] != run1ID {
		t.Fatalf("ready for the coder: %v", ready)
	}
	if other, _ := issueRequest(t, triager, 200, "GET", workspace+"/agent-runs?state=ready", nil, "", ""); len(other["items"].([]any)) != 0 {
		t.Fatalf("another profile's agent sees the run: %v", other)
	}

	// Only the profile's agent-scoped token claims; of concurrent claims one wins.
	claimPath := workspace + "/agent-runs/" + run1ID + "/claim"
	if out, _ := issueRequest(t, dev, 403, "POST", claimPath, nil, "", ""); out["code"] != "agent_token_required" {
		t.Fatalf("session claim: %v", out)
	}
	if out, _ := issueRequest(t, coderIssues, 403, "POST", claimPath, nil, "", ""); out["code"] != "insufficient_scope" {
		t.Fatalf("issues token claim: %v", out)
	}
	issueRequest(t, triager, 404, "POST", claimPath, nil, "", "")
	issueRequest(t, triager, 404, "GET", workspace+"/agent-runs/"+run1ID+"/pipeline", nil, "", "")
	issueRequest(t, coder, 404, "POST", strings.Replace(claimPath, workspace, workspaceB, 1), nil, "", "")
	var wg sync.WaitGroup
	codes := make([]int, 4)
	bodies := make([]map[string]any, 4)
	for i := range codes {
		wg.Add(1)
		go func() {
			defer wg.Done()
			codes[i], bodies[i], _ = coder.do("POST", claimPath, "", map[string]string{"Origin": origin})
		}()
	}
	wg.Wait()
	var l lease
	wins := 0
	for i, c := range codes {
		switch c {
		case 200:
			wins++
			l = lease{bodies[i]["fence"].(float64), bodies[i]["leaseSecret"].(string)}
		case 409:
		default:
			t.Fatalf("claim %d: %d %v", i, c, bodies[i])
		}
	}
	if wins != 1 || l.fence != 1 || bodies[0]["heartbeatIntervalSeconds"] == 0.0 {
		t.Fatalf("concurrent claims: %v %v", codes, bodies)
	}
	if n := count(t, d, `SELECT count(*) FROM agent_runs WHERE id = $1 AND lease_hash = sha256(convert_to($2, 'UTF8'))`, run1ID, l.secret); n != 1 {
		t.Fatal("the lease secret is stored as its hash")
	}
	if strings.Contains(mustJSON(t, runState(t, dev, workspace, run1ID)), l.secret) {
		t.Fatal("run detail shows the lease secret")
	}
	snapshot, _ := issueRequest(t, coder, 200, "GET", workspace+"/agent-runs/"+run1ID+"/pipeline", nil, "", "")
	if snapshot["issue"].(map[string]any)["untrusted"] != true || snapshot["issue"].(map[string]any)["title"] != "Login fails on Safari" ||
		len(snapshot["definition"].(map[string]any)["stages"].([]any)) != 2 {
		t.Fatalf("pipeline snapshot: %v", snapshot)
	}

	// Heartbeats extend the lease; stale fences and wrong secrets are refused.
	runPath := workspace + "/agent-runs/" + run1ID
	if _, err := d.Owner.Exec(t.Context(), `UPDATE agent_runs SET lease_expires_at = now() + interval '5 seconds' WHERE id = $1`, run1ID); err != nil {
		t.Fatal(err)
	}
	beat, _ := issueRequest(t, coder, 200, "POST", runPath+"/heartbeat", l.with(fieldObject{}), "", "")
	if beat["cancelRequested"] != false || count(t, d, `SELECT count(*) FROM agent_runs WHERE id = $1 AND lease_expires_at > now() + interval '2 minutes'`, run1ID) != 1 {
		t.Fatalf("heartbeat: %v", beat)
	}
	for _, bad := range []lease{{l.fence + 1, l.secret}, {l.fence, l.secret + "x"}, {l.fence - 1, l.secret}} {
		if out, _ := issueRequest(t, coder, 409, "POST", runPath+"/heartbeat", bad.with(fieldObject{}), "", ""); out["code"] != "stale_lease" {
			t.Fatalf("stale lease: %v", out)
		}
	}

	// Events: monotonic, idempotent replays, gaps and conflicts refused, stages validated.
	events := runPath + "/events"
	if out, _ := issueRequest(t, coder, 409, "POST", events, l.with(fieldObject{"seq": 2, "message": "skipped"}), "", ""); out["code"] != "event_sequence_gap" || out["expectedSeq"] != 1.0 {
		t.Fatalf("gap: %v", out)
	}
	first := fieldObject{"seq": 1, "stageId": "plan", "stageState": "running", "message": "Planning with token schoty_pat_AbCdEf0123456789xyz now"}
	ev, _ := issueRequest(t, coder, 200, "POST", events, l.with(first), "", "")
	if msg := ev["message"].(string); strings.Contains(msg, "schoty_pat_") || !strings.Contains(msg, "[redacted]") {
		t.Fatalf("message not redacted: %q", msg)
	}
	issueRequest(t, coder, 200, "POST", events, l.with(fieldObject{"seq": 1, "stageId": "plan", "stageState": "running", "message": first["message"]}), "", "")
	if out, _ := issueRequest(t, coder, 409, "POST", events, l.with(fieldObject{"seq": 1, "message": "different"}), "", ""); out["code"] != "event_conflict" {
		t.Fatalf("conflicting replay: %v", out)
	}
	if s := runState(t, dev, workspace, run1ID); s["state"] != "running" || s["lastSeq"] != 1.0 {
		t.Fatalf("running: %v", s)
	}
	// An unknown stage is named as such, not as an issue field (QA A11-1).
	if out, _ := issueRequest(t, coder, 422, "POST", events, l.with(fieldObject{"seq": 2, "stageId": "nope", "stageState": "running"}), "", ""); out["title"] != "Check the fields of the agent request." ||
		fmt.Sprint(out["fieldErrors"]) != "[map[code:not_found field:stageId message:The run's pipeline has no stage nope.]]" {
		t.Fatalf("unknown stage: %v", out)
	}
	if out, _ := issueRequest(t, coder, 409, "POST", events, l.with(fieldObject{"seq": 2, "stageId": "code", "stageState": "running"}), "", ""); out["code"] != "invalid_stage_transition" {
		t.Fatalf("needs unmet: %v", out)
	}
	issueRequest(t, coder, 200, "POST", events, l.with(fieldObject{"seq": 2, "stageId": "plan", "stageState": "succeeded"}), "", "")
	if out, _ := issueRequest(t, coder, 409, "POST", events, l.with(fieldObject{"seq": 3, "stageId": "code", "stageState": "running"}), "", ""); out["code"] != "approval_required" {
		t.Fatalf("approval gate: %v", out)
	}

	// The approval gate: the agent asks, a contributor approves, the stage may start. A muted
	// project still delivers approval requests (ADR 0056).
	muteRule := workspace + "/me/notification-rules/projects/" + leafID(eng)
	issueRequest(t, dev, 200, "PUT", muteRule, fieldObject{"level": "mute"}, "", "")
	requested, _ := issueRequest(t, coder, 201, "POST", runPath+"/approval-requests", l.with(fieldObject{"kind": "stage", "stageId": "code",
		"summary": "Apply the plan", "payload": fieldObject{"diff": "+fix"}}), "", "")
	hash := sha256.Sum256([]byte(`{"diff":"+fix"}`))
	if requested["payloadHash"] != hex.EncodeToString(hash[:]) || requested["state"] != "pending" {
		t.Fatalf("approval request: %v", requested)
	}
	issueRequest(t, coder, 409, "POST", runPath+"/approval-requests", l.with(fieldObject{"kind": "merge", "summary": "Merge"}), "", "")
	if s := runState(t, dev, workspace, run1ID)["state"]; s != "waiting_approval" {
		t.Fatalf("waiting: %v", s)
	}
	if n := count(t, d, `SELECT count(*) FROM notifications WHERE kind = 'approval' AND recipient_id = $1`, devID); n != 1 {
		t.Fatalf("approval notification: %d", n)
	}
	issueRequest(t, dev, 204, "DELETE", muteRule, nil, "", "")
	issueRequest(t, dev, 200, "POST", workspace+"/approvals/"+requested["id"].(string)+"/approve", fieldObject{}, "", "")
	if beat, _ := issueRequest(t, coder, 200, "POST", runPath+"/heartbeat", l.with(fieldObject{}), "", ""); beat["state"] != "running" {
		t.Fatalf("agent sees the approval: %v", beat)
	}
	issueRequest(t, coder, 200, "POST", events, l.with(fieldObject{"seq": 3, "stageId": "code", "stageState": "running"}), "", "")

	// Questions (ADR 0077): the agent asks while its stage runs; approving needs an answer,
	// which the agent reads from its heartbeat; only an approved question takes one.
	asks := runPath + "/approval-requests"
	question := func(stage, text string) fieldObject {
		return l.with(fieldObject{"kind": "question", "stageId": stage, "summary": text, "payload": fieldObject{"question": text}})
	}
	issueRequest(t, coder, 422, "POST", asks, l.with(fieldObject{"kind": "question", "summary": "Which?", "payload": fieldObject{"question": "Which?"}}), "", "")
	issueRequest(t, coder, 422, "POST", asks, l.with(fieldObject{"kind": "question", "stageId": "code", "summary": "Which?", "payload": fieldObject{}}), "", "")
	issueRequest(t, coder, 422, "POST", asks, l.with(fieldObject{"kind": "question", "stageId": "code", "summary": "Which?", "payload": fieldObject{"question": "Which?", "Question": "What?"}}), "", "")
	issueRequest(t, coder, 422, "POST", asks, question("code", "  "), "", "")
	if out, _ := issueRequest(t, coder, 409, "POST", asks, question("plan", "Which database?"), "", ""); out["code"] != "stage_not_running" {
		t.Fatalf("question on a finished stage: %v", out)
	}
	asked, _ := issueRequest(t, coder, 201, "POST", asks, question("code", "Postgres or SQLite?"), "", "")
	askedPath := workspace + "/approvals/" + asked["id"].(string)
	if asked["kind"] != "question" || runState(t, dev, workspace, run1ID)["state"] != "waiting_approval" {
		t.Fatalf("question asked: %v", asked)
	}
	if out, _ := issueRequest(t, dev, 422, "POST", askedPath+"/approve", fieldObject{}, "", ""); out["code"] != "answer_required" {
		t.Fatalf("approve without answer: %v", out)
	}
	if out, _ := issueRequest(t, dev, 422, "POST", askedPath+"/reject", fieldObject{"answer": "No"}, "", ""); out["code"] != "answer_not_allowed" {
		t.Fatalf("reject with answer: %v", out)
	}
	issueRequest(t, dev, 422, "POST", askedPath+"/approve", fieldObject{"answer": "   "}, "", "")
	issueRequest(t, coder, 403, "POST", askedPath+"/approve", fieldObject{"answer": "Mine"}, "", "")
	issueRequest(t, watcher, 403, "POST", askedPath+"/approve", fieldObject{"answer": "Viewer"}, "", "")
	answered, _ := issueRequest(t, dev, 200, "POST", askedPath+"/approve", fieldObject{"answer": "Postgres, as in ADR 0001."}, "", "")
	if answered["answer"] != "Postgres, as in ADR 0001." || answered["state"] != "approved" {
		t.Fatalf("answered: %v", answered)
	}
	issueRequest(t, dev, 409, "POST", askedPath+"/approve", fieldObject{"answer": "Again"}, "", "")
	answerBeat, _ := issueRequest(t, coder, 200, "POST", runPath+"/heartbeat", l.with(fieldObject{}), "", "")
	if a, _ := answerBeat["approval"].(map[string]any); answerBeat["state"] != "running" || a["kind"] != "question" || a["answer"] != "Postgres, as in ADR 0001." {
		t.Fatalf("agent reads the answer: %v", answerBeat)
	}
	if count(t, d, `SELECT count(*) FROM audit_events WHERE action = 'approval.approved' AND details->>'answerLength' = '25'
		AND details::text NOT LIKE '%Postgres%'`) != 1 {
		t.Fatal("the audit records the answer's length, not its text")
	}
	issueRequest(t, coder, 422, "POST", events, l.with(fieldObject{"seq": 4, "artifacts": []fieldObject{{"kind": "log", "url": "http://example.com/log"}}}), "", "")
	issueRequest(t, coder, 200, "POST", events, l.with(fieldObject{"seq": 4, "stageId": "code", "stageState": "succeeded", "message": "Opened PR",
		"artifacts":   []fieldObject{{"kind": "branch", "url": "https://github.com/acme/app/tree/eng-1", "label": "Branch"}},
		"pullRequest": fieldObject{"url": "https://github.com/acme/app/pull/7", "number": 7}}), "", "")
	if s := runState(t, dev, workspace, run1ID); s["pullRequestUrl"] != "https://github.com/acme/app/pull/7" || s["pullRequestNumber"] != 7.0 {
		t.Fatalf("pull request link: %v", s)
	}
	page, _ := issueRequest(t, dev, 200, "GET", events+"?after=1&limit=2", nil, "", "")
	if items := page["items"].([]any); len(items) != 2 || items[0].(map[string]any)["seq"] != 2.0 || page["hasMore"] != true {
		t.Fatalf("event page: %v", page)
	}

	// Usage settles against the budget; a breach requests cancellation and notifies.
	usage := runPath + "/usage"
	issueRequest(t, coder, 200, "POST", usage, l.with(fieldObject{"usageId": "u1", "inputTokens": 300, "outputTokens": 200, "costMinor": 12, "currency": "USD"}), "", "")
	issueRequest(t, coder, 200, "POST", usage, l.with(fieldObject{"usageId": "u1", "inputTokens": 300, "outputTokens": 200, "costMinor": 12, "currency": "USD"}), "", "")
	issueRequest(t, coder, 409, "POST", usage, l.with(fieldObject{"usageId": "u1", "inputTokens": 301, "outputTokens": 200, "costMinor": 12, "currency": "USD"}), "", "")
	issueRequest(t, coder, 422, "POST", usage, l.with(fieldObject{"usageId": "u9", "inputTokens": 1, "outputTokens": 1, "costMinor": 1}), "", "")
	breach, _ := issueRequest(t, coder, 200, "POST", usage, l.with(fieldObject{"usageId": "u2", "inputTokens": 400, "outputTokens": 200}), "", "")
	if breach["budgetBreached"] != true || breach["cancelRequested"] != true {
		t.Fatalf("breach: %v", breach)
	}
	if s := runState(t, dev, workspace, run1ID); s["state"] != "cancel_requested" || s["budgetBreached"] != true || s["usage"].(map[string]any)["costUnknown"] != true {
		t.Fatalf("after breach: %v", s)
	}
	if count(t, d, `SELECT count(*) FROM audit_events WHERE action = 'budget.breached' AND target_id = $1`, budget["id"]) != 1 ||
		count(t, d, `SELECT count(*) FROM notifications WHERE kind = 'agent' AND recipient_id = $1`, devID) != 1 {
		t.Fatal("breach audited and notified")
	}
	if beat, _ := issueRequest(t, coder, 200, "POST", runPath+"/heartbeat", l.with(fieldObject{}), "", ""); beat["cancelRequested"] != true {
		t.Fatalf("heartbeat cancel flag: %v", beat)
	}
	// Outputs follow the snapshot's declared types (V4-8 L2): pr is a pull_request.
	for _, bad := range []any{7, "javascript:alert(1)", "http://github.com/acme/app/pull/7"} {
		issueRequest(t, coder, 422, "POST", runPath+"/complete", l.with(fieldObject{"outcome": "succeeded", "outputs": fieldObject{"pr": bad}}), "", "")
	}
	issueRequest(t, coder, 422, "POST", runPath+"/complete", l.with(fieldObject{"outcome": "succeeded", "outputs": fieldObject{"plan": fieldObject{"x": 1}}}), "", "")
	done, _ := issueRequest(t, coder, 200, "POST", runPath+"/complete", l.with(fieldObject{"outcome": "succeeded",
		"outputs": fieldObject{"pr": "https://github.com/acme/app/pull/7?token=abc#x", "plan": "Fix it"}}), "", "")
	if count(t, d, `SELECT count(*) FROM agent_runs WHERE id = $1 AND outputs = '{"pr": "https://github.com/acme/app/pull/7", "plan": "Fix it"}'::jsonb`, run1ID) != 1 {
		t.Fatal("typed outputs stored cleaned")
	}
	if done["state"] != "succeeded" || done["usage"].(map[string]any)["reservation"] != "settled" {
		t.Fatalf("completed: %v", done)
	}
	if n := count(t, d, `SELECT count(*) FROM ai_reservations WHERE subject_kind = 'agent_run' AND status = 'settled' AND actual_tokens = 1100 AND actual_minor IS NULL`); n != 1 {
		t.Fatal("settled with the reported tokens and an unknown cost")
	}
	if out, _ := issueRequest(t, coder, 409, "POST", runPath+"/heartbeat", l.with(fieldObject{}), "", ""); out["code"] != "run_not_active" {
		t.Fatalf("after completion: %v", out)
	}

	// Concurrency, lease expiry (unknown, never re-dispatched), requeue and cancel.
	issueRequest(t, owner, 200, "PUT", workspace+"/budgets/"+budget["id"].(string), fieldObject{"limitTokens": 1000000, "currency": "USD"}, `"1"`, "")
	triageBody := runBody(triage, triagerProfile)
	runA, _ := issueRequest(t, dev, 201, "POST", queue, triageBody, "", "")
	if out, _ := issueRequest(t, dev, 409, "POST", queue, triageBody, "", ""); out["code"] != "run_active" {
		t.Fatalf("a second unfinished run of the pipeline by the profile on the issue: %v", out)
	}
	other, _ := issueRequest(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(eng), "title": "Second issue"}, "", "i3")
	runB, _ := issueRequest(t, dev, 201, "POST", workspace+"/issues/"+other["id"].(string)+"/agent-runs", triageBody, "", "")
	if runA["state"] != "ready" || runB["state"] != "ready" {
		t.Fatalf("no start approval: %v %v", runA["state"], runB["state"])
	}
	la := claim(t, triager, workspace, runA["id"].(string))
	if out, _ := issueRequest(t, triager, 409, "POST", workspace+"/agent-runs/"+runB["id"].(string)+"/claim", nil, "", ""); out["code"] != "concurrency_limit" {
		t.Fatalf("concurrency: %v", out)
	}
	if _, err := d.Owner.Exec(t.Context(), `UPDATE agent_runs SET lease_expires_at = now() - interval '1 second', heartbeat_at = now() - interval '1 hour' WHERE id = $1`, runA["id"]); err != nil {
		t.Fatal(err)
	}
	if s := runState(t, dev, workspace, runA["id"].(string)); s["stale"] != true {
		t.Fatalf("stale lease shown: %v", s)
	}
	for range 2 {
		if err := svc.ReapAgentRuns(t.Context()); err != nil {
			t.Fatal(err)
		}
	}
	if s := runState(t, dev, workspace, runA["id"].(string)); s["state"] != "unknown" {
		t.Fatalf("expired lease: %v", s["state"])
	}
	if count(t, d, `SELECT count(*) FROM audit_events WHERE action = 'agent_run.lease_lost' AND target_id = $1`, runA["id"]) != 1 ||
		count(t, d, `SELECT count(*) FROM notifications WHERE kind = 'agent' AND recipient_id = $1`, devID) != 2 {
		t.Fatal("lease loss audited once and notified")
	}
	ready, _ = issueRequest(t, triager, 200, "GET", workspace+"/agent-runs?state=ready", nil, "", "")
	if items := ready["items"].([]any); len(items) != 1 || items[0].(map[string]any)["id"] != runB["id"] {
		t.Fatalf("unknown run not re-dispatched: %v", ready)
	}
	issueRequest(t, triager, 409, "POST", workspace+"/agent-runs/"+runA["id"].(string)+"/heartbeat", la.with(fieldObject{}), "", "")
	lb := claim(t, triager, workspace, runB["id"].(string)) // the lost lease no longer counts
	issueRequest(t, watcher, 403, "POST", workspace+"/agent-runs/"+runA["id"].(string)+"/requeue", nil, "", "")
	requeued, _ := issueRequest(t, dev, 200, "POST", workspace+"/agent-runs/"+runA["id"].(string)+"/requeue", nil, "", "")
	if requeued["state"] != "ready" || requeued["lease"].(map[string]any)["fence"] != 2.0 {
		t.Fatalf("requeued: %v", requeued)
	}
	if out, _ := issueRequest(t, triager, 409, "POST", workspace+"/agent-runs/"+runA["id"].(string)+"/heartbeat", la.with(fieldObject{}), "", ""); out["code"] != "stale_lease" {
		t.Fatalf("old fence after requeue: %v", out)
	}
	issueRequest(t, dev, 409, "POST", workspace+"/agent-runs/"+runB["id"].(string)+"/requeue", nil, "", "")
	issueRequest(t, watcher, 403, "POST", workspace+"/agent-runs/"+runB["id"].(string)+"/cancel", nil, "", "")
	if c, _ := issueRequest(t, dev, 200, "POST", workspace+"/agent-runs/"+runB["id"].(string)+"/cancel", nil, "", ""); c["state"] != "cancel_requested" {
		t.Fatalf("cancel held run: %v", c)
	}
	beatB, _ := issueRequest(t, triager, 200, "POST", workspace+"/agent-runs/"+runB["id"].(string)+"/heartbeat", lb.with(fieldObject{}), "", "")
	if beatB["cancelRequested"] != true {
		t.Fatalf("cancel flag: %v", beatB)
	}
	if c, _ := issueRequest(t, triager, 200, "POST", workspace+"/agent-runs/"+runB["id"].(string)+"/complete", lb.with(fieldObject{"outcome": "canceled"}), "", ""); c["state"] != "canceled" {
		t.Fatalf("cancel acknowledged: %v", c)
	}
	if c, _ := issueRequest(t, dev, 200, "POST", workspace+"/agent-runs/"+runA["id"].(string)+"/cancel", nil, "", ""); c["state"] != "canceled" {
		t.Fatalf("cancel ready run: %v", c)
	}
	issueRequest(t, dev, 409, "POST", workspace+"/agent-runs/"+runA["id"].(string)+"/cancel", nil, "", "")

	// A revoked token stops the agent at once.
	runC, _ := issueRequest(t, dev, 201, "POST", queue, triageBody, "", "")
	lc := claim(t, triager, workspace, runC["id"].(string))
	tokens, _ := issueRequest(t, owner, 200, "GET", workspace+"/service-identities/"+triagerID+"/tokens", nil, "", "")
	tokenID := tokens["items"].([]any)[0].(map[string]any)["id"].(string)
	issueRequest(t, owner, 204, "DELETE", workspace+"/service-identities/"+triagerID+"/tokens/"+tokenID, nil, "", "")
	issueRequest(t, triager, 401, "POST", workspace+"/agent-runs/"+runC["id"].(string)+"/heartbeat", lc.with(fieldObject{}), "", "")

	// Rejecting fails the run; requeue asks for a new start approval, which can expire.
	runD, _ := issueRequest(t, dev, 201, "POST", queue, runBody(codePipeline, coderProfile), "", "")
	startD := runD["approvals"].([]any)[0].(map[string]any)["id"].(string)
	issueRequest(t, lead, 200, "POST", workspace+"/approvals/"+startD+"/reject", fieldObject{"comment": "Not now"}, "", "")
	if s := runState(t, dev, workspace, runD["id"].(string)); s["state"] != "failed" || !strings.Contains(fmt.Sprint(s["error"]), "Not now") {
		t.Fatalf("rejected: %v", s)
	}
	requeuedD, _ := issueRequest(t, dev, 200, "POST", workspace+"/agent-runs/"+runD["id"].(string)+"/requeue", nil, "", "")
	if requeuedD["state"] != "queued" || len(requeuedD["approvals"].([]any)) != 2 {
		t.Fatalf("requeued with a new start approval: %v", requeuedD)
	}
	newStart := requeuedD["approvals"].([]any)[1].(map[string]any)["id"].(string)
	if _, err := d.Owner.Exec(t.Context(), `UPDATE agent_approvals SET expires_at = now() - interval '1 second' WHERE id = $1`, newStart); err != nil {
		t.Fatal(err)
	}
	if out, _ := issueRequest(t, dev, 409, "POST", workspace+"/approvals/"+newStart+"/approve", fieldObject{}, "", ""); out["code"] != "approval_expired" {
		t.Fatalf("expired approval: %v", out)
	}
	if err := svc.ReapAgentRuns(t.Context()); err != nil {
		t.Fatal(err)
	}
	if s := runState(t, dev, workspace, runD["id"].(string)); s["state"] != "failed" || s["approvals"].([]any)[1].(map[string]any)["state"] != "expired" {
		t.Fatalf("after expiry: %v", s)
	}
	if n := count(t, d, `SELECT count(*) FROM ai_reservations WHERE subject_kind = 'agent_run' AND status = 'reserved'`); n != 1 {
		t.Fatalf("only the run held by the revoked agent keeps a reservation: %d", n) // runC
	}

	// Audit and events.
	for _, action := range []string{"agent_profile.created", "pipeline.published", "agent_run.queued", "agent_run.claimed", "agent_run.event",
		"agent_run.usage", "approval.requested", "approval.approved", "approval.rejected", "approval.expired", "agent_run.completed", "agent_run.requeued",
		"agent_run.cancel_requested", "agent_run.canceled"} {
		if count(t, d, `SELECT count(*) FROM audit_events WHERE action = $1`, action) == 0 {
			t.Errorf("no %s audit", action)
		}
	}
	if count(t, d, `SELECT count(*) FROM outbox_events WHERE type = 'agent_run.changed' AND resource_type = 'agent_run'`) == 0 ||
		count(t, d, `SELECT count(*) FROM outbox_events WHERE type = 'project.pipelines_changed'`) == 0 {
		t.Fatal("run and pipeline events written")
	}
	issues, _ := issueRequest(t, watcher, 200, "GET", queue, nil, "", "")
	if len(issues["items"].([]any)) != 4 {
		t.Fatalf("issue runs: %v", issues)
	}
	if list, _ := issueRequest(t, dev, 200, "GET", workspace+"/agent-runs?state=succeeded&issueId="+issueID, nil, "", ""); len(list["items"].([]any)) != 1 {
		t.Fatalf("filtered runs: %v", list)
	}
	outsider, _ := registerWorkspaceMember(t, owner, workspace, "outsider@example.com", "member")
	if list, _ := issueRequest(t, outsider, 200, "GET", workspace+"/agent-runs", nil, "", ""); len(list["items"].([]any)) != 0 {
		t.Fatalf("runs in unreadable projects: %v", list)
	}
	issueRequest(t, outsider, 404, "GET", runPath, nil, "", "")
	issueRequest(t, owner, 409, "DELETE", profiles+"/"+coderProfile["id"].(string), nil, `"1"`, "")
}

// The automation action agent.queue queues through the same checks, once per trigger.
func TestAutomationQueuesAgentRun(t *testing.T) {
	d, owner, workspace, _, _ := bootServer(t, httpserver.Deps{})
	svc := tenancy.New(d.App)
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	botID, _ := agentToken(t, owner, workspace, "Triager", []string{"agent"}, eng)
	profile, _ := issueRequest(t, owner, 201, "POST", workspace+"/agent-profiles", fieldObject{"serviceIdentityId": botID, "displayName": "Triager",
		"avatarColor": "#993366", "capabilities": []string{"planning"}}, "", "")
	pipeline := publishedPipeline(t, owner, eng, "Triage", pipelineDef(stage("triage", "planning", nil, false, nil, nil)))
	r := rule(t, owner, eng+"/automations", "Triage new issues", definition(map[string]any{"type": "issue.created"}, []map[string]any{
		{"id": "queue", "type": "action", "action": map[string]any{"type": "agent.queue", "agentProfileId": profile["id"], "pipelineId": pipeline}},
	}, [3]string{"trigger", "queue", ""}))
	if probs := r["draftProblems"].([]any); len(probs) != 0 {
		t.Fatalf("draft problems: %v", probs)
	}
	path := eng + "/automations/" + r["id"].(string)
	// A profile or pipeline that is not the workspace's or the project's is a draft problem, and
	// the rule cannot be published (QA A16-2).
	unknown := "01a28800-0000-7000-8000-000000000001"
	broken := rule(t, owner, eng+"/automations", "Unknown agent", definition(map[string]any{"type": "issue.created"}, []map[string]any{
		{"id": "queue", "type": "action", "action": map[string]any{"type": "agent.queue", "agentProfileId": unknown, "pipelineId": unknown}},
	}, [3]string{"trigger", "queue", ""}))
	if probs := fmt.Sprint(broken["draftProblems"]); !strings.Contains(probs, "agentProfile:"+unknown) || !strings.Contains(probs, "pipeline:"+unknown) {
		t.Fatalf("unknown agent references: %v", broken["draftProblems"])
	}
	issueRequest(t, owner, 422, "POST", eng+"/automations/"+broken["id"].(string)+"/publish", nil, fmt.Sprintf(`"%v"`, broken["version"]), "")
	before, _ := issueRequest(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(eng), "title": "Before the rule"}, "", "a0")
	dry, _ := issueRequest(t, owner, 200, "POST", path+"/dry-run", fieldObject{"issueId": before["id"]}, "", "")
	if steps := dry["steps"].([]any); len(steps) != 1 || steps[0].(map[string]any)["outcome"] != "would_run" {
		t.Fatalf("dry run: %v", dry)
	}
	if n := count(t, d, `SELECT count(*) FROM agent_runs`); n != 0 {
		t.Fatal("a dry run queues nothing")
	}
	publish(t, owner, path, r["version"])
	issue, _ := issueRequest(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(eng), "title": "Crash on start"}, "", "a1")
	drain(t, d, svc)
	drain(t, d, svc)
	if n := count(t, d, `SELECT count(*) FROM agent_runs WHERE issue_id = $1 AND automation_run_id IS NOT NULL AND state = 'queued'`, issue["id"]); n != 1 {
		t.Fatalf("runs queued by the rule: %d", n)
	}
	// Losing the agent's project access fails the step through the same checks.
	if _, err := d.Owner.Exec(t.Context(), `UPDATE agent_profiles SET enabled = false`); err != nil {
		t.Fatal(err)
	}
	issueRequest(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(eng), "title": "Second"}, "", "a2")
	drain(t, d, svc)
	if n := count(t, d, `SELECT count(*) FROM automation_runs WHERE status = 'failed' AND error LIKE '%agentProfileId%'`); n != 1 {
		t.Fatalf("failed step: %d", n)
	}
}

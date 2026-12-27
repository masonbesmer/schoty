//go:build integration

package httpserver_test

import (
	"strings"
	"testing"
)

// ADR 0199: a contributor sends an agent back to the pull request of a finished run, with instructions and the checks
// that failed; one agent works on a pull request at a time, and a closed one takes no more work.
func TestAgentRunFollowUp(t *testing.T) {
	t.Parallel()
	d, owner, workspace, _, ownerID := bootMembershipServer(t)
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	dev, devID := registerWorkspaceMember(t, owner, workspace, "dev@example.test", "member")
	grantFixture(t, owner, eng, devID, "contributor")
	viewer, viewerID := registerWorkspaceMember(t, owner, workspace, "viewer@example.test", "member")
	grantFixture(t, owner, eng, viewerID, "viewer")
	stranger, _ := registerWorkspaceMember(t, owner, workspace, "stranger@example.test", "guest")
	profile, coder, _ := agentProfileFixture(t, owner, workspace, "Coder", []string{"coding"}, false, eng)
	gated, second, _ := agentProfileFixture(t, owner, workspace, "Second", []string{"coding"}, true, eng)
	writer, _, _ := agentProfileFixture(t, owner, workspace, "Writer", []string{"writing"}, false, eng)
	pipeline := publishedPipeline(t, owner, eng, "Implement", pipelineDef(stage("code", "coding", nil, false, nil, nil)))
	issue := issueBody(t, dev, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(eng), "title": "Broken"}, "", "i1")["id"].(string)
	runs := workspace + "/agent-runs/"
	first := issueBody(t, dev, 201, "POST", workspace+"/issues/"+issue+"/agent-runs", fieldObject{"pipelineId": pipeline, "agentProfileId": profile["id"],
		"budgetEstimate": fieldObject{"tokens": 700}}, "", "")["id"].(string)
	if first := runState(t, dev, workspace, first); first["followUpOf"] != nil {
		t.Fatalf("a first run follows nothing: %v", first)
	} else if first["followCi"] != false {
		t.Fatalf("following CI is opt-in: %v", first)
	}

	const pr = "https://github.com/acme/app/pull/7"
	finish := func(agent *client, run string, withPR bool) {
		t.Helper()
		l := claim(t, agent, workspace, run)
		issueBody(t, agent, 200, "POST", runs+run+"/events", l.with(fieldObject{"seq": 1, "stageId": "code", "stageState": "running"}), "", "")
		done := fieldObject{"seq": 2, "stageId": "code", "stageState": "succeeded"}
		if withPR {
			done["pullRequest"] = fieldObject{"url": pr, "number": 7}
		}
		issueBody(t, agent, 200, "POST", runs+run+"/events", l.with(done), "", "")
		issueBody(t, agent, 200, "POST", runs+run+"/complete", l.with(fieldObject{"outcome": "succeeded"}), "", "")
	}
	refused := func(c *client, status int, run string, body fieldObject, code string) {
		t.Helper()
		if out := issueBody(t, c, status, "POST", runs+run+"/follow-ups", body, "", ""); code != "" && out["code"] != code && fieldCode(out) != code {
			t.Fatalf("refusal: %v, want %s", out, code)
		}
	}
	refused(dev, 409, first, fieldObject{}, "agent_run_state")
	finish(coder, first, true)

	// The Git connection saw one check fail on the pull request's head.
	const sha = "1111111111111111111111111111111111111111"
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := d.Owner.Exec(t.Context(), query, args...); err != nil {
			t.Fatal(err)
		}
	}
	ws := leafID(workspace)
	exec(`INSERT INTO git_connections (workspace_id, name, kind, base_url, credential, webhook_secret, created_by) VALUES ($1, 'GitHub', 'pat', 'https://api.github.com', '\x00', '\x00', $2)`, ws, ownerID)
	exec(`INSERT INTO git_repositories (workspace_id, connection_id, provider_repo_id, full_name, html_url) SELECT workspace_id, id, 1, 'acme/app', 'https://github.com/acme/app' FROM git_connections WHERE workspace_id = $1`, ws)
	exec(`INSERT INTO git_links (workspace_id, issue_id, repository_id, kind, remote_id, url, title, state, head_sha, ci_status, source)
		SELECT workspace_id, $2, id, 'pull_request', '7', $3, 'Fix', 'open', $4, 'failure', 'key' FROM git_repositories WHERE workspace_id = $1`, ws, issue, pr, sha)
	exec(`INSERT INTO git_checks (workspace_id, repository_id, head_sha, name, status, url, updated_at)
		SELECT workspace_id, id, $2, c.name, c.status, 'https://ci.example/1', now() FROM git_repositories, (VALUES ('prettier', 'failure'), ('tests', 'success')) c (name, status) WHERE workspace_id = $1`, ws, sha)

	// Who may ask, and with what.
	refused(viewer, 403, first, fieldObject{}, "")
	refused(stranger, 404, first, fieldObject{}, "")
	refused(coder, 403, first, fieldObject{}, "") // an agent token never queues work for itself
	refused(dev, 422, first, fieldObject{"instructions": strings.Repeat("x", 8001)}, "")
	refused(dev, 422, first, fieldObject{"agentProfileId": writer["id"]}, "agentProfileId:missing_capability")

	next := issueBody(t, dev, 201, "POST", runs+first+"/follow-ups", fieldObject{"instructions": "  Run prettier.  ", "followCi": true}, "", "")
	id := next["id"].(string)
	if next["state"] != "ready" || next["followUpOf"] != first || next["instructions"] != "Run prettier." || next["followCi"] != true || next["pullRequestUrl"] != pr || next["pullRequestNumber"] != 7.0 ||
		next["agentProfileId"] != profile["id"] || next["requestedBy"] != devID || next["usage"].(map[string]any)["estimateTokens"] != 700.0 {
		t.Fatalf("follow-up: %v", next)
	}
	if count(t, d, `SELECT count(*) FROM audit_events WHERE action = 'agent_run.queued' AND target_id = $1 AND details->>'followUpOf' = $2`, id, first) != 1 {
		t.Fatal("the follow-up is audited with its earlier run")
	}
	refused(dev, 409, first, fieldObject{"agentProfileId": gated["id"]}, "run_active") // another agent, same pull request

	input := issueBody(t, coder, 200, "GET", runs+id+"/pipeline", nil, "", "")["followUp"].(map[string]any)
	checks := input["failedChecks"].([]any)
	if input["pullRequest"].(map[string]any)["url"] != pr || input["instructions"] != "Run prettier." || len(checks) != 1 || checks[0].(map[string]any)["name"] != "prettier" {
		t.Fatalf("what the agent gets: %v", input)
	}
	if input["requeued"] != false {
		t.Fatalf("a follow-up was asked for: %v", input)
	}
	finish(coder, id, false) // no changes: the pull request stays on the run, which can be followed up again

	// Another agent, whose profile needs a start approval: the approver sees what it is asked to do.
	third := issueBody(t, dev, 201, "POST", runs+id+"/follow-ups", fieldObject{"agentProfileId": gated["id"], "instructions": "Try again."}, "", "")
	start := third["approvals"].([]any)[0].(map[string]any)
	if third["state"] != "queued" || start["payload"].(map[string]any)["pullRequest"] != pr || start["payload"].(map[string]any)["instructions"] != "Try again." {
		t.Fatalf("gated follow-up: %v", third)
	}
	issueBody(t, dev, 200, "POST", workspace+"/approvals/"+start["id"].(string)+"/approve", fieldObject{}, "", "")
	finish(second, third["id"].(string), false)

	exec(`UPDATE git_links SET state = 'closed' WHERE workspace_id = $1`, ws)
	refused(dev, 409, id, fieldObject{"instructions": "Go on."}, "pull_request_closed")

	// ADR 0207: changes to a merged pull request get a run that opens its own, with nothing but the instructions to go by.
	exec(`UPDATE git_links SET state = 'merged' WHERE workspace_id = $1`, ws)
	refused(dev, 422, id, fieldObject{}, "instructions:required")
	after := issueBody(t, dev, 201, "POST", runs+id+"/follow-ups", fieldObject{"agentProfileId": gated["id"], "instructions": "Make it blue."}, "", "")
	afterID := after["id"].(string)
	start = after["approvals"].([]any)[0].(map[string]any)
	if after["followUpOf"] != id || after["pullRequestUrl"] != nil || start["payload"].(map[string]any)["pullRequest"] != pr || start["payload"].(map[string]any)["merged"] != true {
		t.Fatalf("follow-up of a merged pull request: %v", after)
	}
	refused(dev, 409, id, fieldObject{"instructions": "Make it red."}, "run_active")
	issueBody(t, dev, 200, "POST", workspace+"/approvals/"+start["id"].(string)+"/approve", fieldObject{}, "", "")
	followUp := func() map[string]any {
		t.Helper()
		return issueBody(t, second, 200, "GET", runs+afterID+"/pipeline", nil, "", "")["followUp"].(map[string]any)
	}
	if in := followUp(); in["merged"] != true || in["requeued"] != false || in["pullRequest"].(map[string]any)["url"] != pr || in["instructions"] != "Make it blue." || len(in["failedChecks"].([]any)) != 0 {
		t.Fatalf("what the agent gets after a merge: %v", in)
	}
	al := claim(t, second, workspace, afterID)
	const own = "https://github.com/acme/app/pull/8"
	issueBody(t, second, 200, "POST", runs+afterID+"/events", al.with(fieldObject{"seq": 1, "message": "Opened it", "pullRequest": fieldObject{"url": own, "number": 8}}), "", "")
	if in := followUp(); in["merged"] != false || in["pullRequest"].(map[string]any)["url"] != own || in["instructions"] != "Make it blue." { // as after a requeue
		t.Fatalf("a run with its own pull request goes on with that: %v", in)
	}
	issueBody(t, second, 200, "POST", runs+afterID+"/complete", al.with(fieldObject{"outcome": "failed"}), "", "")

	// A run that opened no pull request leaves nothing to go on with.
	plain := issueBody(t, dev, 201, "POST", workspace+"/issues/"+issue+"/agent-runs", fieldObject{"pipelineId": pipeline, "agentProfileId": profile["id"]}, "", "")["id"].(string)
	if out := issueBody(t, coder, 200, "GET", runs+plain+"/pipeline", nil, "", ""); out["followUp"] != nil || out["followCi"] != false {
		t.Fatalf("a first run has nothing to go on with: %v", out["followUp"])
	}
	l := claim(t, coder, workspace, plain)
	ci := func(c *client, status int, proof fieldObject, code string) {
		t.Helper()
		if out := issueBody(t, c, status, "POST", runs+plain+"/ci", proof, "", ""); out["code"] != code {
			t.Fatalf("reading CI: %v, want %s", out, code)
		}
	}
	ci(dev, 403, l.with(fieldObject{}), "agent_token_required")
	ci(second, 404, l.with(fieldObject{}), "not_found")
	ci(coder, 409, fieldObject{"fence": l.fence, "leaseSecret": "wrong"}, "stale_lease")
	ci(coder, 409, l.with(fieldObject{}), "no_pull_request")
	issueBody(t, coder, 200, "POST", runs+plain+"/events", l.with(fieldObject{"seq": 1, "stageId": "code", "stageState": "running"}), "", "")
	issueBody(t, coder, 200, "POST", runs+plain+"/events", l.with(fieldObject{"seq": 2, "stageId": "code", "stageState": "succeeded"}), "", "")
	issueBody(t, coder, 200, "POST", runs+plain+"/complete", l.with(fieldObject{"outcome": "succeeded"}), "", "")
	refused(dev, 409, plain, fieldObject{}, "no_pull_request")
}

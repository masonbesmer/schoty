//go:build integration

package httpserver_test

import (
	"testing"
)

// ADR 0203: a project manager deletes a run that failed or was canceled, with all that is stored under it; what it spent
// still counts, a follow-up only loses the reference, and any other run stays.
func TestDeleteAgentRun(t *testing.T) {
	t.Parallel()
	d, owner, workspace, _, _ := bootMembershipServer(t)
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	manager, managerID := registerWorkspaceMember(t, owner, workspace, "manager@example.test", "member")
	grantFixture(t, owner, eng, managerID, "manager")
	dev, devID := registerWorkspaceMember(t, owner, workspace, "dev@example.test", "member")
	grantFixture(t, owner, eng, devID, "contributor")
	outsider, _ := registerWorkspaceMember(t, owner, workspace, "outsider@example.test", "member")
	profile, coder, _ := agentProfileFixture(t, owner, workspace, "Coder", []string{"coding"}, false, eng)
	pipeline := publishedPipeline(t, owner, eng, "Implement", pipelineDef(stage("code", "coding", nil, false, nil, nil)))
	runs := workspace + "/agent-runs/"
	queue := func(key string) string {
		t.Helper()
		issue := issueBody(t, dev, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(eng), "title": key}, "", key)["id"].(string)
		return issueBody(t, dev, 201, "POST", workspace+"/issues/"+issue+"/agent-runs", fieldObject{"pipelineId": pipeline, "agentProfileId": profile["id"],
			"budgetEstimate": fieldObject{"tokens": 700}}, "", "")["id"].(string)
	}
	finish := func(run, outcome string) {
		t.Helper()
		l := claim(t, coder, workspace, run)
		issueBody(t, coder, 200, "POST", runs+run+"/events", l.with(fieldObject{"seq": 1, "stageId": "code", "stageState": "running"}), "", "")
		issueBody(t, coder, 200, "POST", runs+run+"/usage", l.with(fieldObject{"usageId": "u1", "inputTokens": 40, "outputTokens": 2, "costMinor": 5, "currency": "USD"}), "", "")
		issueBody(t, coder, 200, "POST", runs+run+"/events", l.with(fieldObject{"seq": 2, "stageId": "code", "stageState": outcome}), "", "")
		issueBody(t, coder, 200, "POST", runs+run+"/complete", l.with(fieldObject{"outcome": outcome}), "", "")
	}
	conflict := func(run string) {
		t.Helper()
		if out := issueBody(t, manager, 409, "DELETE", runs+run, nil, "", ""); out["code"] != "agent_run_state" {
			t.Fatalf("a run that did not fail: %v", out)
		}
	}

	failed := queue("failed")
	conflict(failed) // ready
	finish(failed, "failed")
	issueBody(t, dev, 403, "DELETE", runs+failed, nil, "", "")
	issueBody(t, outsider, 404, "DELETE", runs+failed, nil, "", "")
	issueBody(t, coder, 403, "DELETE", runs+failed, nil, "", "") // an agent's token

	// A run that followed it up keeps going without it.
	later := queue("later")
	if _, err := d.Owner.Exec(t.Context(), `UPDATE agent_runs SET follow_up_of = $2 WHERE id = $1`, later, failed); err != nil {
		t.Fatal(err)
	}
	settled := `SELECT count(*) FROM ai_reservations a JOIN agent_runs r ON r.reservation_id = a.id WHERE r.id = $1 AND a.status = 'settled'`
	if count(t, d, settled, failed) != 1 {
		t.Fatal("the failed run is settled")
	}
	spent := count(t, d, `SELECT count(*) FROM ai_reservations WHERE status = 'settled'`)

	issueRequest(t, manager, 204, "DELETE", runs+failed, nil, "", "")
	issueBody(t, manager, 404, "GET", runs+failed, nil, "", "")
	issueBody(t, manager, 404, "DELETE", runs+failed, nil, "", "")
	for _, table := range []string{"agent_run_stages", "agent_run_events", "agent_run_usage", "agent_approvals"} {
		if n := count(t, d, `SELECT count(*) FROM `+table+` WHERE run_id = $1`, failed); n != 0 {
			t.Errorf("%s keeps %d rows of the deleted run", table, n)
		}
	}
	if count(t, d, `SELECT count(*) FROM ai_reservations WHERE status = 'settled'`) != spent {
		t.Error("what the run spent is forgotten")
	}
	if run := runState(t, dev, workspace, later); run["followUpOf"] != nil || run["state"] != "ready" {
		t.Errorf("the follow-up: %v", run)
	}
	if count(t, d, `SELECT count(*) FROM audit_events WHERE action = 'agent_run.deleted' AND target_id = $1 AND actor_user_id = $2`, failed, managerID) != 1 ||
		count(t, d, `SELECT count(*) FROM outbox_events WHERE type = 'project.agent_runs_changed' AND resource_type = 'project' AND resource_id = $1`, leafID(eng)) != 1 {
		t.Error("the deletion is audited and announced once")
	}

	// A canceled run can go too; one that succeeded is the record of its work.
	issueBody(t, dev, 200, "POST", runs+later+"/cancel", nil, "", "")
	issueRequest(t, manager, 204, "DELETE", runs+later, nil, "", "")
	done := queue("done")
	finish(done, "succeeded")
	conflict(done)

	// The database refuses another workspace's run, one that did not fail, and deleting parts of a run.
	for name, setting := range map[string]string{"no tenant": "", "another tenant": "00000000-0000-7000-8000-000000000001", "a succeeded run": leafID(workspace)} {
		var deleted bool
		tx, err := d.App.Begin(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		if _, err := tx.Exec(t.Context(), `SELECT set_config('schoty.workspace_id', $1, true)`, setting); err != nil {
			t.Fatal(err)
		}
		if err := tx.QueryRow(t.Context(), `SELECT delete_agent_run($1, $2)`, leafID(workspace), done).Scan(&deleted); err != nil || deleted {
			t.Errorf("%s: deleted %v, %v", name, deleted, err)
		}
		if _, err := tx.Exec(t.Context(), `DELETE FROM agent_run_events WHERE run_id = $1`, done); err == nil {
			t.Errorf("%s: the app role deleted events", name)
		}
		_ = tx.Rollback(t.Context())
	}
}

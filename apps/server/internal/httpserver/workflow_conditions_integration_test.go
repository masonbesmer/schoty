//go:build integration

package httpserver_test

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"schoty/internal/httpserver"
	"schoty/internal/realtime"
	"schoty/internal/tenancy"

	"github.com/google/uuid"
)

const (
	gitShipTransition   = "7b1f0c2e-1c1d-4c55-9a43-4f3f6f0a0001"
	gitVerifyTransition = "7b1f0c2e-1c1d-4c55-9a43-4f3f6f0a0002"
	gitReviewTransition = "7b1f0c2e-1c1d-4c55-9a43-4f3f6f0a0003"
	approveStart        = "7b1f0c2e-1c1d-4c55-9a43-4f3f6f0a0011"
	approveFinish       = "7b1f0c2e-1c1d-4c55-9a43-4f3f6f0a0012"
	thirdSHA            = "3333333333333333333333333333333333333333"
	fourthSHA           = "4444444444444444444444444444444444444444"
)

// transitionFails asserts a 422 with code and exactly the failed rule kinds, and that
// the problem carries none of the hidden strings.
func transitionFails(t *testing.T, c *client, path, transition, code string, rules []string, hidden ...string) {
	t.Helper()
	out, _ := issueRequest(t, c, 422, "POST", path+"/transition", fieldObject{"transitionId": transition}, issueTag(t, c, path), fmt.Sprint("t-", time.Now().UnixNano()))
	raw, _ := json.Marshal(out)
	var got []string
	for _, r := range out["failedRules"].([]any) {
		got = append(got, r.(string))
	}
	if out["code"] != code || !slices.Equal(got, rules) {
		t.Fatalf("problem: %s", raw)
	}
	for _, h := range hidden {
		if strings.Contains(string(raw), h) {
			t.Fatalf("problem disclosed %q: %s", h, raw)
		}
	}
}

func transitionTo(t *testing.T, c *client, path, transition, status string) {
	t.Helper()
	row, _ := issueRequest(t, c, 200, "POST", path+"/transition", fieldObject{"transitionId": transition}, issueTag(t, c, path), fmt.Sprint("t-", time.Now().UnixNano()))
	if row["status"] != status {
		t.Fatalf("status %v, want %s", row["status"], status)
	}
}

func TestWorkflowGitConditions(t *testing.T) {
	t.Parallel()
	fake := &fakeGitHub{ci: map[string]string{}, calls: map[string]int{}}
	gh := httptest.NewTLSServer(fake)
	defer gh.Close()
	fake.web = gh.URL
	cfg := &tenancy.GitConfig{MasterKey: make([]byte, 32), HTTP: gh.Client()}
	_, owner, workspace, _, _ := bootServer(t, httpserver.Deps{Git: cfg})
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	writer, writerID := registerWorkspaceMember(t, owner, workspace, "writer@example.test", "member")
	grantFixture(t, owner, eng, writerID, "contributor")

	statuses := []fieldObject{workflowStatus("backlog", "backlog"), workflowStatus("review", "active"), workflowStatus("done", "done")}
	flow := draftWorkflow(t, owner, workspace, workflowBody("backlog", statuses, []fieldObject{
		{"id": gitShipTransition, "name": "Ship", "from": "backlog", "to": "done", "validator": fieldObject{"kind": "git-pull-request", "prState": "merged"}},
		{"id": gitVerifyTransition, "name": "Verify", "from": "backlog", "to": "review", "validator": fieldObject{"kind": "git-ci-passing"}},
		{"id": gitReviewTransition, "name": "Review", "from": "backlog", "to": "review", "condition": fieldObject{"kind": "git-pull-request", "prState": "open"}},
	}))
	publishWorkflow(t, owner, flow, `"1"`, "initial", nil)
	bindWorkflow(t, owner, eng, flow, 1)
	_, eng1 := createGraphIssue(t, owner, workspace, eng, "Merge-me", nil)
	_, eng2 := createGraphIssue(t, owner, workspace, eng, "Check-me", nil)
	_, eng3 := createGraphIssue(t, owner, workspace, eng, "Closed-one", nil)
	_, eng4 := createGraphIssue(t, owner, workspace, eng, "Unmapped-one", nil)

	created, _ := issueRequest(t, owner, 201, "POST", workspace+"/git/connections", fieldObject{"name": "GitHub", "kind": "pat", "token": fakeToken, "baseUrl": gh.URL}, "", "")
	secret, hook := created["webhookSecret"].(string), created["connection"].(map[string]any)["webhookPath"].(string)
	repo, _ := issueRequest(t, owner, 201, "POST", workspace+"/git/repositories", fieldObject{"connectionId": created["connection"].(map[string]any)["id"], "fullName": "acme/widgets"}, "", "")
	issueRequest(t, owner, 204, "PUT", eng+"/repositories/"+repo["id"].(string), nil, "", "")
	now := time.Now().UTC().Truncate(time.Second)
	delivery := 0
	deliver := func(event string, payload map[string]any) {
		t.Helper()
		delivery++
		payload["repository"] = map[string]any{"id": 42}
		if code := signedDelivery(t, owner, hook, secret, event, fmt.Sprintf("bbbbbbbb-%04d", delivery), payload); code != 202 {
			t.Fatalf("delivery: %d", code)
		}
	}
	pull := func(n int, title, sha, state string, merged bool, at time.Time) map[string]any {
		pr := fake.pull(n, title, "branch", sha, at)
		pr["state"], pr["merged"] = state, merged
		return map[string]any{"pull_request": pr}
	}
	ci := func(sha, state string, at time.Time) {
		deliver("status", map[string]any{"sha": sha, "context": "ci", "state": state, "updated_at": at})
	}

	// Merged pull request: blocked while the linked PR is open, allowed once a webhook marks it merged.
	transitionFails(t, writer, eng1, gitShipTransition, "transition_validation_failed", []string{"git-pull-request"})
	listed, _ := issueRequest(t, writer, 200, "GET", eng1+"/transitions", nil, "", "")
	if len(listed["items"].([]any)) != 2 {
		t.Fatalf("review condition without an open PR: %v", listed)
	}
	deliver("pull_request", pull(7, "ENG-1 Secret login fix", headSHA, "open", false, now))
	transitionFails(t, writer, eng1, gitShipTransition, "transition_validation_failed", []string{"git-pull-request"}, "Secret login", "pull/7", headSHA)
	if listed, _ = issueRequest(t, writer, 200, "GET", eng1+"/transitions", nil, "", ""); len(listed["items"].([]any)) != 3 {
		t.Fatalf("open PR condition: %v", listed)
	}
	deliver("pull_request", pull(7, "ENG-1 Secret login fix", headSHA, "closed", true, now.Add(time.Minute)))
	transitionTo(t, writer, eng1, gitShipTransition, "done")

	// CI: no status and failure block, success passes.
	deliver("pull_request", pull(8, "ENG-2 Cache", otherSHA, "open", false, now))
	transitionFails(t, writer, eng2, gitVerifyTransition, "transition_validation_failed", []string{"git-ci-passing"})
	ci(otherSHA, "failure", now)
	transitionFails(t, writer, eng2, gitVerifyTransition, "transition_validation_failed", []string{"git-ci-passing"}, "Cache", otherSHA)
	ci(otherSHA, "success", now.Add(time.Minute))
	transitionTo(t, writer, eng2, gitVerifyTransition, "review")

	// Closed-unmerged links are ignored: alone they do not pass; with a failing CI they do not block.
	deliver("pull_request", pull(10, "ENG-3 Abandoned", thirdSHA, "closed", false, now))
	ci(thirdSHA, "failure", now)
	transitionFails(t, writer, eng3, gitVerifyTransition, "transition_validation_failed", []string{"git-ci-passing"})
	deliver("pull_request", pull(11, "ENG-3 Second try", fourthSHA, "open", false, now))
	ci(fourthSHA, "success", now)
	transitionTo(t, writer, eng3, gitVerifyTransition, "review")

	// Links removed with the repository mapping no longer count.
	deliver("pull_request", pull(12, "ENG-4 Merged", headSHA, "closed", true, now))
	if links := gitLinks(t, owner, eng4); len(links) != 1 || links[0]["state"] != "merged" {
		t.Fatalf("ENG-4 links: %v", links)
	}
	issueRequest(t, owner, 204, "DELETE", eng+"/repositories/"+repo["id"].(string), nil, "", "")
	transitionFails(t, writer, eng4, gitShipTransition, "transition_validation_failed", []string{"git-pull-request"})
}

func TestWorkflowApprovals(t *testing.T) {
	t.Parallel()
	hub := realtime.NewHub(time.Minute)
	go hub.Run(t.Context())
	d, owner, workspace, workspaceB, _ := bootServer(t, httpserver.Deps{Hub: hub, EventHeartbeat: 300 * time.Millisecond})
	svc := tenancy.New(d.App)
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	alice, aliceID := registerWorkspaceMember(t, owner, workspace, "alice@example.test", "member")
	bob, bobID := registerWorkspaceMember(t, owner, workspace, "bob@example.test", "member")
	carol, carolID := registerWorkspaceMember(t, owner, workspace, "carol@example.test", "member")
	dave, daveID := registerWorkspaceMember(t, owner, workspace, "dave@example.test", "member")
	viewer, viewerID := registerWorkspaceMember(t, owner, workspace, "viewer@example.test", "member")
	guest, guestID := registerWorkspaceMember(t, owner, workspace, "guest@example.test", "guest")
	nobody, _ := registerWorkspaceMember(t, owner, workspace, "nobody@example.test", "member")
	outsider, _ := registerWorkspaceMember(t, owner, workspaceB, "outsider@example.test", "member")
	grantFixture(t, owner, eng, aliceID, "contributor")
	grantFixture(t, owner, eng, bobID, "contributor")
	carolGrant := grantFixture(t, owner, eng, carolID, "manager")
	daveGrant := grantFixture(t, owner, eng, daveID, "contributor")
	grantFixture(t, owner, eng, viewerID, "viewer")
	grantFixture(t, owner, eng, guestID, "guest-commenter")
	botID, bot := agentToken(t, owner, workspace, "Bot", []string{"mcp", "issues:read", "issues:write"}, eng)

	statuses := []fieldObject{workflowStatus("backlog", "backlog"), workflowStatus("active", "active"), workflowStatus("done", "done")}
	issueRequest(t, owner, 422, "POST", workspace+"/workflows", workflowBody("backlog", statuses, []fieldObject{
		{"id": approveStart, "name": "Start", "from": "backlog", "to": "active", "validator": fieldObject{"kind": "approvals", "count": 11}}}), "", "bad")
	flow := draftWorkflow(t, owner, workspace, workflowBody("backlog", statuses, []fieldObject{
		{"id": approveStart, "name": "Start", "from": "backlog", "to": "active", "validator": fieldObject{"kind": "approvals", "count": 2}},
		{"id": approveFinish, "name": "Finish", "from": "active", "to": "done", "condition": fieldObject{"kind": "approvals", "count": 1, "role": "manager"}},
	}))
	publishWorkflow(t, owner, flow, `"1"`, "initial", nil)
	bindWorkflow(t, owner, eng, flow, 1)
	i1, i1Path := createGraphIssue(t, owner, workspace, eng, "Approve-me", fieldObject{"assigneeIds": []string{bobID, daveID}})
	workspaceRequest(t, owner, 204, "DELETE", eng+"/grants/"+daveGrant, nil, workspacePrecondition(workspaceVersion(t, owner, eng)))
	approvals := i1Path + "/approvals"
	approvers := func(c *client, path string) []string {
		t.Helper()
		out, _ := issueRequest(t, c, 200, "GET", path+"/approvals", nil, "", "")
		ids := []string{}
		for _, item := range out["items"].([]any) {
			ids = append(ids, item.(map[string]any)["userId"].(string))
		}
		return ids
	}
	approve := func(c *client, path string) {
		t.Helper()
		issueRequest(t, c, 200, "POST", path+"/approvals", nil, issueTag(t, c, path), "")
	}

	// Authorization: contributors and managers only; others 403, unreadable and foreign 404.
	tag := issueTag(t, owner, i1Path)
	issueRequest(t, alice, 428, "POST", approvals, nil, "", "")
	issueRequest(t, alice, 412, "POST", approvals, nil, `"99"`, "")
	issueRequest(t, viewer, 403, "POST", approvals, nil, tag, "")
	issueRequest(t, guest, 403, "POST", approvals, nil, tag, "")
	for _, method := range []string{"GET", "POST", "DELETE"} {
		path := approvals
		if method == "DELETE" {
			path += "/mine"
		}
		if out, _ := issueRequest(t, bot, 403, method, path, nil, tag, ""); out["code"] != "token_not_allowed" {
			t.Fatalf("token %s: %v", method, out)
		}
	}
	// Below the HTTP layer the service refuses service identities too.
	if _, _, err := svc.SetIssueApproval(t.Context(), uuid.MustParse(botID), uuid.MustParse(leafID(workspace)), uuid.MustParse(i1["id"].(string)),
		tenancy.AuditMeta{}, &tag, true); !errors.Is(err, tenancy.ErrForbidden) {
		t.Fatalf("service identity approval: %v", err)
	}
	issueRequest(t, nobody, 404, "POST", approvals, nil, tag, "")
	issueRequest(t, nobody, 404, "GET", approvals, nil, "", "")
	issueRequest(t, dave, 404, "POST", approvals, nil, tag, "")
	issueRequest(t, outsider, 404, "POST", approvals, nil, tag, "")
	issueRequest(t, owner, 404, "POST", strings.Replace(approvals, workspace, workspaceB, 1), nil, tag, "")
	issueRequest(t, owner, 404, "GET", strings.Replace(approvals, workspace, workspaceB, 1), nil, "", "")
	if got := approvers(viewer, i1Path); len(got) != 0 {
		t.Fatalf("approvals: %v", got)
	}

	// Events go to readers only; assignees who can read are notified, others not.
	beacon := createProjectFixture(t, owner, workspace, "beacon", "BEACON", "Beacon")
	workspaceRequest(t, owner, 200, "PATCH", beacon, map[string]string{"visibility": "workspace"}, workspacePrecondition(workspaceVersion(t, owner, beacon)))
	readerStream, daveStream := openStream(t, viewer, workspace), openStream(t, dave, workspace)
	approve(bob, i1Path)
	approve(alice, i1Path)
	approve(alice, i1Path)
	if got := approvers(viewer, i1Path); !slices.Equal(got, []string{bobID, aliceID}) {
		t.Fatalf("approvals: %v", got)
	}
	for {
		if ev := readerStream.event(i1["id"].(string)); ev["eventType"] == "issue.approvals_changed" {
			break
		}
	}
	// An issue on a project everyone reads marks the end of what Dave was sent.
	marker, _ := createGraphIssue(t, owner, workspace, beacon, "Marker", nil)
	daveStream.event(marker["id"].(string))
	if daveStream.leaked(i1["id"].(string)) {
		t.Fatal("approval event reached a user who cannot read the issue")
	}
	if n := count(t, d, `SELECT count(*) FROM notifications WHERE kind = 'approved' AND recipient_id = $1`, bobID); n != 1 {
		t.Fatalf("assignee notifications: %d", n)
	}
	if n := count(t, d, `SELECT count(*) FROM notifications WHERE kind = 'approved' AND recipient_id IN ($1, $2)`, daveID, aliceID); n != 0 {
		t.Fatalf("non-reader or actor notified: %d", n)
	}
	if n := count(t, d, `SELECT count(*) FROM audit_events WHERE action = 'issue.approved' AND target_id = $1`, i1["id"]); n != 2 {
		t.Fatalf("audit: %d", n)
	}
	if n := count(t, d, `SELECT count(*) FROM issue_activity WHERE kind = 'issue.approved' AND issue_id = $1`, i1["id"]); n != 2 {
		t.Fatalf("activity: %d", n)
	}

	// Own approval is not counted; a third person's is; the transition clears approvals.
	transitionFails(t, bob, i1Path, approveStart, "transition_validation_failed", []string{"approvals"}, aliceID)
	approve(carol, i1Path)
	transitionTo(t, bob, i1Path, approveStart, "active")
	if got := approvers(bob, i1Path); len(got) != 0 {
		t.Fatalf("approvals survived the status change: %v", got)
	}

	// Withdraw, and a demoted approver no longer counts for a manager rule.
	approve(alice, i1Path)
	issueRequest(t, alice, 200, "DELETE", approvals+"/mine", nil, issueTag(t, alice, i1Path), "")
	issueRequest(t, alice, 200, "DELETE", approvals+"/mine", nil, issueTag(t, alice, i1Path), "")
	if n := count(t, d, `SELECT count(*) FROM audit_events WHERE action = 'issue.approval_withdrawn' AND target_id = $1`, i1["id"]); n != 1 {
		t.Fatalf("withdrawal audit: %d", n)
	}
	transitionFails(t, bob, i1Path, approveFinish, "transition_unavailable", []string{"approvals"})
	// A board move into the condition's status names the failed rule too.
	finishView, _ := issueRequest(t, owner, 201, "POST", workspace+"/views", fieldObject{"name": "Finish board", "scope": "workspace", "query": fieldObject{}}, "", "finish-board")
	finishBoard := workspace + "/views/" + finishView["id"].(string)
	finishColumns, _ := issueRequest(t, owner, 200, "PUT", finishBoard+"/columns", fieldObject{"columns": []fieldObject{
		boardColumn(nil, "Done", boardMapping(eng, "done", true))}}, `"1"`, "")
	if out, _ := issueRequest(t, owner, 422, "POST", finishBoard+"/move-card", fieldObject{"issueId": i1["id"], "columnId": columnIDs(finishColumns)[0]},
		issueTag(t, owner, i1Path), "finish-move"); out["code"] != "transition_unavailable" || fmt.Sprint(out["failedRules"]) != "[approvals]" {
		t.Fatalf("board move: %v", out)
	}
	approve(carol, i1Path)
	if listed, _ := issueRequest(t, bob, 200, "GET", i1Path+"/transitions", nil, "", ""); len(listed["items"].([]any)) != 1 {
		t.Fatalf("manager approval: %v", listed)
	}
	workspaceRequest(t, owner, 204, "DELETE", eng+"/grants/"+carolGrant, nil, workspacePrecondition(workspaceVersion(t, owner, eng)))
	carolGrant = grantFixture(t, owner, eng, carolID, "contributor")
	transitionFails(t, bob, i1Path, approveFinish, "transition_unavailable", []string{"approvals"})
	approve(owner, i1Path)
	transitionTo(t, bob, i1Path, approveFinish, "done")

	// Bulk edit: cannot bypass, and its status change clears approvals.
	i2, i2Path := createGraphIssue(t, owner, workspace, eng, "Bulk-approved", nil)
	i3, i3Path := createGraphIssue(t, owner, workspace, eng, "Bulk-unapproved", nil)
	approve(alice, i2Path)
	approve(carol, i2Path)
	approve(alice, i3Path)
	body, _ := issueRequest(t, owner, 200, "POST", workspace+"/issues/bulk", fieldObject{"items": []fieldObject{{"id": i2["id"], "version": 1}, {"id": i3["id"], "version": 1}},
		"changes": fieldObject{"status": "active"}}, "", "bulk")
	results := bulkResults(t, body)
	if results[i2["id"].(string)]["outcome"] != "updated" || results[i3["id"].(string)]["problem"].(map[string]any)["code"] != "transition_validation_failed" {
		t.Fatalf("bulk: %v", body)
	}
	if got := approvers(owner, i2Path); len(got) != 0 {
		t.Fatalf("bulk status change kept approvals: %v", got)
	}
	if row, _ := issueRequest(t, owner, 200, "GET", i3Path, nil, "", ""); row["status"] != "backlog" || len(approvers(owner, i3Path)) != 1 {
		t.Fatalf("bulk bypassed the validator: %v", row["status"])
	}

	// Board move cannot bypass.
	view, _ := issueRequest(t, owner, 201, "POST", workspace+"/views", fieldObject{"name": "Board", "scope": "workspace", "query": fieldObject{}}, "", "board")
	board := workspace + "/views/" + view["id"].(string)
	columns, _ := issueRequest(t, owner, 200, "PUT", board+"/columns", fieldObject{"columns": []fieldObject{
		boardColumn(nil, "Backlog", boardMapping(eng, "backlog", true)), boardColumn(nil, "Active", boardMapping(eng, "active", true)),
	}}, `"1"`, "")
	issueRequest(t, owner, 422, "POST", board+"/move-card", fieldObject{"issueId": i3["id"], "columnId": columnIDs(columns)[1]}, issueTag(t, owner, i3Path), "move")
	if row, _ := issueRequest(t, owner, 200, "GET", i3Path, nil, "", ""); row["status"] != "backlog" {
		t.Fatal("board move bypassed the validator")
	}

	// MCP (agent token) cannot bypass.
	cs := mcpConnect(t, owner.srv, bot.bearer)
	if _, msg := mcpCall(t, cs, "transition_issue", map[string]any{"issue": i3["id"], "status": "active",
		"expectedVersion": count(t, d, `SELECT version FROM issues WHERE id = $1`, i3["id"])}, true); !strings.Contains(msg, "transition_validation_failed") {
		t.Fatalf("MCP transition: %s", msg)
	}
	if row, _ := issueRequest(t, owner, 200, "GET", i3Path, nil, "", ""); row["status"] != "backlog" {
		t.Fatal("MCP bypassed the validator")
	}

	// Moving to another project resets approvals (the status id means another workflow there).
	ops := createProjectFixture(t, owner, workspace, "ops", "OPS", "Operations")
	grantFixture(t, owner, ops, aliceID, "contributor")
	grantFixture(t, owner, ops, bobID, "contributor")
	_, i5Path := createGraphIssue(t, owner, workspace, eng, "Moved-approved", nil)
	approve(alice, i5Path)
	issueRequest(t, owner, 200, "POST", i5Path+"/move", fieldObject{"projectId": leafID(ops)}, issueTag(t, owner, i5Path), "move-i5")
	if got := approvers(owner, i5Path); len(got) != 0 {
		t.Fatalf("approvals survived the move: %v", got)
	}

	// A person demoted to viewer can still withdraw their approval.
	approve(carol, i2Path)
	workspaceRequest(t, owner, 204, "DELETE", eng+"/grants/"+carolGrant, nil, workspacePrecondition(workspaceVersion(t, owner, eng)))
	grantFixture(t, owner, eng, carolID, "viewer")
	issueRequest(t, carol, 403, "POST", i2Path+"/approvals", nil, issueTag(t, carol, i2Path), "")
	issueRequest(t, carol, 200, "DELETE", i2Path+"/approvals/mine", nil, issueTag(t, carol, i2Path), "")
	if got := approvers(owner, i2Path); len(got) != 0 {
		t.Fatalf("withdrawal by a viewer: %v", got)
	}

	// Automation (runs as its owner) cannot bypass, and its status change clears approvals.
	rules := eng + "/automations"
	r := rule(t, owner, rules, "Start urgent", definition(map[string]any{"type": "issue.updated"}, []map[string]any{
		{"id": "urgent", "type": "condition", "condition": map[string]any{"field": "priority", "op": "in", "values": []string{"urgent"}}},
		{"id": "start", "type": "action", "action": map[string]any{"type": "issue.transition", "toStatus": "active"}},
	}, [3]string{"trigger", "urgent", ""}, [3]string{"urgent", "start", "true"}))
	publish(t, owner, rules+"/"+r["id"].(string), r["version"])
	_, i4Path := createGraphIssue(t, owner, workspace, eng, "Automated-approved", nil)
	approve(alice, i4Path)
	approve(bob, i4Path)
	issueRequest(t, owner, 200, "PATCH", i3Path, fieldObject{"priority": "urgent"}, issueTag(t, owner, i3Path), "")
	issueRequest(t, owner, 200, "PATCH", i4Path, fieldObject{"priority": "urgent"}, issueTag(t, owner, i4Path), "")
	drain(t, d, svc)
	if row, _ := issueRequest(t, owner, 200, "GET", i3Path, nil, "", ""); row["status"] != "backlog" {
		t.Fatal("automation bypassed the validator")
	}
	if n := count(t, d, `SELECT count(*) FROM automation_runs WHERE issue_id = $1 AND status = 'failed'`, i3["id"]); n != 1 {
		t.Fatalf("blocked automation runs: %d", n)
	}
	if row, _ := issueRequest(t, owner, 200, "GET", i4Path, nil, "", ""); row["status"] != "active" || len(approvers(owner, i4Path)) != 0 {
		t.Fatalf("automation transition: %v, approvals %v", row["status"], approvers(owner, i4Path))
	}
}

// V77-F1: an approval by the person behind a service identity does not count when that
// identity transitions: the requester of its unfinished agent runs, the creator of its
// live tokens, and the owner of an automation rule that runs as it.
func TestWorkflowApprovalsBehindServiceIdentity(t *testing.T) {
	t.Parallel()
	d, owner, workspace, _, _ := bootServer(t, httpserver.Deps{})
	svc := tenancy.New(d.App)
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	carol, carolID := registerWorkspaceMember(t, owner, workspace, "carol@example.test", "member")
	dave, daveID := registerWorkspaceMember(t, owner, workspace, "dave@example.test", "member")
	grantFixture(t, owner, eng, carolID, "contributor")
	grantFixture(t, owner, eng, daveID, "contributor")
	botID, bot := agentToken(t, owner, workspace, "Bot", []string{"agent", "issues:read", "issues:write"}, eng)
	profile, _ := issueRequest(t, owner, 201, "POST", workspace+"/agent-profiles", fieldObject{"serviceIdentityId": botID, "displayName": "Bot",
		"avatarColor": "#336699", "capabilities": []string{"planning"}}, "", "")
	pipeline := publishedPipeline(t, owner, eng, "Plan", pipelineDef(stage("plan", "planning", nil, false, nil, nil)))

	statuses := []fieldObject{workflowStatus("backlog", "backlog"), workflowStatus("active", "active")}
	flow := draftWorkflow(t, owner, workspace, workflowBody("backlog", statuses, []fieldObject{
		{"id": approveStart, "name": "Start", "from": "backlog", "to": "active", "condition": fieldObject{"kind": "approvals", "count": 1}}}))
	publishWorkflow(t, owner, flow, `"1"`, "initial", nil)
	bindWorkflow(t, owner, eng, flow, 1)
	approve := func(c *client, path string) {
		t.Helper()
		issueRequest(t, c, 200, "POST", path+"/approvals", nil, issueTag(t, c, path), "")
	}

	// Carol's approval counts for the agent until she queues one of its runs.
	_, before := createGraphIssue(t, owner, workspace, eng, "Before-run", nil)
	approve(carol, before)
	transitionTo(t, bot, before, approveStart, "active")
	issue, path := createGraphIssue(t, owner, workspace, eng, "Agent-run", nil)
	approve(carol, path)
	issueRequest(t, carol, 201, "POST", workspace+"/issues/"+issue["id"].(string)+"/agent-runs", fieldObject{"pipelineId": pipeline, "agentProfileId": profile["id"]}, "", "")
	transitionFails(t, bot, path, approveStart, "transition_unavailable", []string{"approvals"})
	// The owner created the agent's token: their approval does not count either.
	approve(owner, path)
	transitionFails(t, bot, path, approveStart, "transition_unavailable", []string{"approvals"})
	approve(dave, path)
	transitionTo(t, bot, path, approveStart, "active")

	// An automation rule running as the agent: its owner's approval does not count.
	lead, leadID := registerWorkspaceMember(t, owner, workspace, "lead@example.test", "member")
	grantFixture(t, owner, eng, leadID, "manager")
	rules := eng + "/automations"
	def := definition(map[string]any{"type": "issue.updated"}, []map[string]any{
		{"id": "urgent", "type": "condition", "condition": map[string]any{"field": "priority", "op": "in", "values": []string{"urgent"}}},
		{"id": "start", "type": "action", "action": map[string]any{"type": "issue.transition", "toStatus": "active"}},
	}, [3]string{"trigger", "urgent", ""}, [3]string{"urgent", "start", "true"})
	r, _ := issueRequest(t, lead, 201, "POST", rules, fieldObject{"name": "Start urgent", "draft": def, "runAs": botID}, "", "")
	publish(t, lead, rules+"/"+r["id"].(string), r["version"])
	automated, automatedPath := createGraphIssue(t, owner, workspace, eng, "Automated", nil)
	approve(lead, automatedPath)
	issueRequest(t, dave, 200, "PATCH", automatedPath, fieldObject{"priority": "urgent"}, issueTag(t, dave, automatedPath), "")
	drain(t, d, svc)
	if row, _ := issueRequest(t, owner, 200, "GET", automatedPath, nil, "", ""); row["status"] != "backlog" {
		t.Fatal("the rule's owner approved their own rule's transition")
	}
	if n := count(t, d, `SELECT count(*) FROM automation_runs WHERE issue_id = $1 AND status = 'failed'`, automated["id"]); n != 1 {
		t.Fatalf("blocked automation runs: %d", n)
	}
}

//go:build integration

package httpserver_test

import (
	"slices"
	"testing"
)

// ADR 0113 (A07-7): GET /approvals/issues lists the issues waiting for the caller's workflow
// approval: an outgoing defined transition with an approvals rule the caller's role counts for,
// fewer approvals than it needs, not yet approved by the caller.
func TestIssuesAwaitingApproval(t *testing.T) {
	t.Parallel()
	_, owner, workspace, workspaceB, _ := bootMembershipServer(t)
	eng := createProjectFixture(t, owner, workspace, "eng", "ENG", "Engineering")
	ops := createProjectFixture(t, owner, workspace, "ops", "OPS", "Operations")
	alice, aliceID := registerWorkspaceMember(t, owner, workspace, "alice@example.test", "member")
	carol, carolID := registerWorkspaceMember(t, owner, workspace, "carol@example.test", "member")
	viewer, viewerID := registerWorkspaceMember(t, owner, workspace, "viewer@example.test", "member")
	guest, guestID := registerWorkspaceMember(t, owner, workspace, "guest@example.test", "guest")
	outsider, _ := registerWorkspaceMember(t, owner, workspaceB, "outsider@example.test", "member")
	grantFixture(t, owner, eng, aliceID, "contributor")
	grantFixture(t, owner, eng, carolID, "manager")
	grantFixture(t, owner, eng, viewerID, "viewer")
	grantFixture(t, owner, eng, guestID, "guest-commenter")
	grantFixture(t, owner, ops, aliceID, "contributor")
	_, bot := agentToken(t, owner, workspace, "Bot", []string{"issues:read"}, eng)

	statuses := []fieldObject{workflowStatus("backlog", "backlog"), workflowStatus("active", "active"), workflowStatus("done", "done")}
	flow := draftWorkflow(t, owner, workspace, workflowBody("backlog", statuses, []fieldObject{
		{"id": approveStart, "name": "Start", "from": "backlog", "to": "active", "validator": fieldObject{"kind": "approvals", "count": 2}},
		{"id": approveFinish, "name": "Finish", "from": "active", "to": "done", "condition": fieldObject{"kind": "approvals", "count": 1, "role": "manager"}},
	}))
	publishWorkflow(t, owner, flow, `"1"`, "initial", nil)
	bindWorkflow(t, owner, eng, flow, 1)
	i1, i1Path := createGraphIssue(t, owner, workspace, eng, "First", nil)
	i2, i2Path := createGraphIssue(t, owner, workspace, eng, "Second", nil)
	i3, i3Path := createGraphIssue(t, owner, workspace, eng, "Third", nil)
	createGraphIssue(t, owner, workspace, ops, "Unbound", nil) // built-in workflow: no approvals

	list := workspace + "/approvals/issues"
	waiting := func(c *client, query string) []string {
		t.Helper()
		page, _ := issueRequest(t, c, 200, "GET", list+query, nil, "", "")
		return itemIDs(page)
	}
	approve := func(c *client, path string) {
		t.Helper()
		issueRequest(t, c, 200, "POST", path+"/approvals", nil, issueTag(t, c, path), "")
	}
	id := func(row fieldObject) string { return row["id"].(string) }

	if got := waiting(alice, ""); !slices.Equal(got, []string{id(i1), id(i2), id(i3)}) {
		t.Fatalf("alice before: %v", got)
	}
	// Third moves to active through Start (two approvals); only managers count for Finish.
	approve(alice, i3Path)
	approve(carol, i3Path)
	transitionTo(t, owner, i3Path, approveStart, "active")
	if got := waiting(alice, ""); !slices.Equal(got, []string{id(i1), id(i2)}) {
		t.Fatalf("alice after Start: %v", got)
	}
	if got := waiting(carol, ""); !slices.Equal(got, []string{id(i1), id(i2), id(i3)}) {
		t.Fatalf("carol after Start: %v", got)
	}
	// The caller's own approval removes an issue for them; enough approvals remove it for all.
	approve(alice, i1Path)
	if got := waiting(alice, ""); !slices.Equal(got, []string{id(i2)}) {
		t.Fatalf("alice after approving: %v", got)
	}
	if got := waiting(carol, ""); !slices.Equal(got, []string{id(i1), id(i2), id(i3)}) {
		t.Fatalf("carol with one approval on First: %v", got)
	}
	approve(carol, i1Path)
	if got := waiting(owner, ""); !slices.Equal(got, []string{id(i2), id(i3)}) {
		t.Fatalf("owner after two approvals: %v", got)
	}
	// Pages of one.
	first, _ := issueRequest(t, carol, 200, "GET", list+"?limit=1", nil, "", "")
	cursor, _ := first["nextCursor"].(string)
	if !slices.Equal(itemIDs(first), []string{id(i2)}) || cursor == "" {
		t.Fatalf("first page: %v", first)
	}
	if got := waiting(carol, "?limit=1&cursor="+cursor); !slices.Equal(got, []string{id(i3)}) {
		t.Fatalf("second page: %v", got)
	}
	// Trashed issues leave the list.
	issueRequest(t, owner, 204, "DELETE", i2Path, nil, issueTag(t, owner, i2Path), "trash-second")
	if got := waiting(carol, ""); !slices.Equal(got, []string{id(i3)}) {
		t.Fatalf("after trash: %v", got)
	}

	// Refusals: people who cannot approve see nothing; other workspaces and API tokens are refused.
	for name, c := range map[string]*client{"viewer": viewer, "guest": guest} {
		if got := waiting(c, ""); len(got) != 0 {
			t.Fatalf("%s sees %v", name, got)
		}
	}
	issueRequest(t, outsider, 404, "GET", list, nil, "", "")
	if p, _ := issueRequest(t, bot, 403, "GET", list, nil, "", ""); p["code"] != "token_not_allowed" {
		t.Fatalf("API token: %v", p)
	}
	issueRequest(t, carol, 400, "GET", list+"?limit=0", nil, "", "")
}

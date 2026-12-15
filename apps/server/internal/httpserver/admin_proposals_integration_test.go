//go:build integration

package httpserver_test

import (
	"testing"
)

// A17-3: a change to a project the caller can only view says which role to ask for;
// everything else forbidden keeps the generic text.
func TestViewOnlyProjectAnswer(t *testing.T) {
	_, owner, a, _, _ := bootMembershipServer(t)
	member, _ := registerWorkspaceMember(t, owner, a, "member@example.com", "member")
	viewer, viewerID := registerWorkspaceMember(t, owner, a, "viewer@example.com", "member")
	shared := createProjectFixture(t, owner, a, "shared", "SHARED", "Shared")
	workspaceRequest(t, owner, 200, "PATCH", shared, map[string]string{"visibility": "workspace"}, workspacePrecondition(workspaceVersion(t, owner, shared)))
	private := createProjectFixture(t, owner, a, "private", "PRIV", "Private")
	grantFixture(t, owner, private, viewerID, "viewer")
	const title = "You can view this project. Ask a project manager for contributor access."
	for _, c := range []struct {
		name    string
		actor   *client
		project string
	}{{"member through workspace visibility", member, shared}, {"viewer grant", viewer, private}} {
		t.Run(c.name, func(t *testing.T) {
			issue, response := issueRequest(t, owner, 201, "POST", a+"/issues", map[string]any{"projectId": leafID(c.project), "title": "Read only"}, "", "create-"+leafID(c.project))
			body, _ := issueRequest(t, c.actor, 403, "PATCH", a+"/issues/"+issue["id"].(string), map[string]any{"title": "Changed"}, response.Header.Get("ETag"), "")
			if body["code"] != "forbidden" || body["title"] != title {
				t.Fatalf("view-only answer: %v", body)
			}
		})
	}
	// Creating a project is not a project change: the generic answer stays.
	body, _ := workspaceRequest(t, member, 403, "POST", a+"/projects", map[string]string{"slug": "denied", "key": "DENIED", "name": "Denied"}, sameOrigin)
	if body["title"] == title {
		t.Fatal("a workspace-level refusal used the project text")
	}
}

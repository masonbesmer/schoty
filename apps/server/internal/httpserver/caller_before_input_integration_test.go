//go:build integration

package httpserver_test

import (
	"strings"
	"testing"

	"github.com/google/uuid"
)

// QA A16-1: on the operations that read their input before the caller, a signed-out caller
// gets 401 and a person outside the workspace (or a made-up workspace) 404, whatever the
// body or query says; members still get the validation answer.
func TestCallerCheckedBeforeInput(t *testing.T) {
	t.Parallel()
	_, owner, workspace, _, _ := bootMembershipServer(t)
	outsider, outsiderID := registerWorkspaceMember(t, owner, workspace, "outsider@example.com", "member")
	workspaceRequest(t, owner, 204, "DELETE", workspace+"/members/"+outsiderID, nil, workspacePrecondition(workspaceVersion(t, owner, workspace)))
	anon := &client{t: t, srv: owner.srv}

	id := func() string { return uuid.NewString() }
	operations := [][2]string{
		{"POST", "/issues/" + id() + "/git-links"},
		{"GET", "/issues/" + id() + "/git-branches"},
		{"PATCH", "/members/" + id()},
		{"POST", "/plugins"},
		{"POST", "/service-identities"},
		{"POST", "/service-identities/" + id() + "/tokens"},
		{"POST", "/projects/" + id() + "/pipelines"},
		{"PUT", "/projects/" + id() + "/pipelines/" + id()},
		{"POST", "/budgets"},
		{"PUT", "/budgets/" + id()},
		{"POST", "/invites"},
		{"POST", "/issues/bulk"},
		{"GET", "/schedule"},
		{"GET", "/dashboards/" + id() + "/data"},
		{"POST", "/issues/" + id() + "/reschedule-preview"},
		{"PUT", "/projects/" + id() + "/publications/" + id()},
		{"POST", "/projects/" + id() + "/milestones"},
		{"PUT", "/projects/" + id() + "/milestones/" + id()},
		{"POST", "/projects/" + id() + "/automations"},
		{"PUT", "/projects/" + id() + "/automations/" + id()},
		{"POST", "/projects/" + id() + "/automations/import"},
		{"POST", "/projects/" + id() + "/recurrences/" + id() + "/catch-up"},
		{"PUT", "/me/notification-rules/projects/" + id()},
		{"GET", "/me/dashboard"},
		{"POST", "/me/api-tokens"},
		{"POST", "/me/push-devices"},
		{"POST", "/agent-runs/" + id() + "/live-activity"},
		{"PUT", "/issues/" + id() + "/attachments/" + id() + "/content"},
		{"POST", "/views/" + id() + "/background-image"},
		{"POST", "/projects/" + id() + "/imports/csv"},
		{"POST", "/projects/" + id() + "/imports/csv/preview"},
	}
	made := "/api/v4/workspaces/" + uuid.NewString()
	for _, op := range operations {
		for _, c := range []struct {
			who    *client
			prefix string
			want   int
		}{{anon, workspace, 401}, {outsider, workspace, 404}, {outsider, made, 404}} {
			code, body, _ := c.who.do(op[0], c.prefix+op[1], "{}", sameOrigin)
			if code != c.want {
				t.Errorf("%s %s%s: got %d %v, want %d", op[0], strings.TrimPrefix(c.prefix, workspace), op[1], code, body["code"], c.want)
			}
		}
	}
	if code, body, _ := anon.do("POST", "/api/v4/workspaces/import", "{}", sameOrigin); code != 401 {
		t.Errorf("POST /workspaces/import signed out: %d %v", code, body["code"])
	}

	// A member still gets the validation answer.
	member, memberID := registerWorkspaceMember(t, owner, workspace, "member@example.com", "admin")
	if code, body, _ := member.do("POST", workspace+"/service-identities", "{}", sameOrigin); code != 422 {
		t.Errorf("member, invalid body: %d %v", code, body["code"])
	}
	// A person who is not an instance administrator is refused before the password is checked.
	if code, body, _ := member.do("PUT", "/api/v4/admin/users/"+memberID+"/password", `{"password":"short"}`, sameOrigin); code != 403 {
		t.Errorf("non-administrator, short password: %d %v", code, body["code"])
	}
}

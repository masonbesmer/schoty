package access

import "testing"

func TestProjectPermissions(t *testing.T) {
	workspace := func(role WorkspaceRole) Workspace { return Workspace{Active: true, Role: role} }
	tests := []struct {
		name    string
		project Project
		want    [4]bool // read, administer, mutate issues, comment
	}{
		{"no membership", Project{Workspace: workspace(""), WorkspaceVisible: true, UserGrant: Manager}, [4]bool{}},
		{"disabled owner", Project{Workspace: Workspace{Role: Owner}, UserGrant: Manager}, [4]bool{}},
		{"workspace owner", Project{Workspace: workspace(Owner)}, [4]bool{true, true, true, true}},
		{"workspace admin", Project{Workspace: workspace(Admin)}, [4]bool{true, true, true, true}},
		{"private", Project{Workspace: workspace(Member)}, [4]bool{}},
		{"workspace visible", Project{Workspace: workspace(Member), WorkspaceVisible: true}, [4]bool{true, false, false, false}},
		{"owning team member", Project{Workspace: workspace(Member), OwningTeamRole: "member"}, [4]bool{true, false, true, true}},
		{"owning team lead", Project{Workspace: workspace(Member), OwningTeamRole: "lead"}, [4]bool{true, true, true, true}},
		{"explicit viewer overrides member", Project{Workspace: workspace(Member), OwningTeamRole: "member", UserGrant: Viewer}, [4]bool{true, false, false, false}},
		{"direct manager", Project{Workspace: workspace(Member), UserGrant: Manager}, [4]bool{true, true, true, true}},
		{"grantee team", Project{Workspace: workspace(Member), TeamGrants: []ProjectRole{Contributor}}, [4]bool{true, false, true, true}},
		{"highest explicit grant", Project{Workspace: workspace(Member), UserGrant: Viewer, TeamGrants: []ProjectRole{GuestCommenter, Manager}}, [4]bool{true, true, true, true}},
		{"guest with stale team membership", Project{Workspace: workspace(Guest), WorkspaceVisible: true, OwningTeamRole: "lead", TeamGrants: []ProjectRole{Manager}}, [4]bool{}},
		{"guest with stale elevated grant", Project{Workspace: workspace(Guest), UserGrant: Contributor}, [4]bool{}},
		{"guest viewer", Project{Workspace: workspace(Guest), UserGrant: Viewer}, [4]bool{true, false, false, false}},
		{"guest commenter", Project{Workspace: workspace(Guest), UserGrant: GuestCommenter}, [4]bool{true, false, false, true}},
		{"archived", Project{Workspace: workspace(Owner), Archived: true}, [4]bool{true, true, false, false}},
		// A plugin's identity: only its direct viewer or contributor grant counts (ADR 0053).
		{"plugin without grant", Project{Workspace: workspace(Member), GrantsOnly: true, WorkspaceVisible: true, OwningTeamRole: "lead",
			TeamGrants: []ProjectRole{Manager}}, [4]bool{}},
		{"plugin viewer", Project{Workspace: workspace(Member), GrantsOnly: true, UserGrant: Viewer, TeamGrants: []ProjectRole{Manager}}, [4]bool{true, false, false, false}},
		{"plugin contributor", Project{Workspace: workspace(Member), GrantsOnly: true, UserGrant: Contributor}, [4]bool{true, false, true, true}},
		{"plugin with a manager grant", Project{Workspace: workspace(Member), GrantsOnly: true, UserGrant: Manager}, [4]bool{}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			p := tt.project
			got := [4]bool{p.CanRead(), p.CanAdminister(), p.CanMutateIssues(), p.CanComment()}
			if got != tt.want {
				t.Fatalf("read/administer/mutate/comment = %v, want %v", got, tt.want)
			}
		})
	}
}

func TestWorkspaceRoleAdministration(t *testing.T) {
	targets := []WorkspaceRole{Owner, Admin, Member, Guest, "unknown"}
	for _, tt := range []struct {
		actor Workspace
		want  [5]bool
	}{
		{Workspace{Active: true, Role: Owner}, [5]bool{true, true, true, true, false}},
		{Workspace{Active: true, Role: Admin}, [5]bool{false, false, true, true, false}},
		{Workspace{Active: true, Role: Member}, [5]bool{}},
		{Workspace{Active: true, Role: Guest}, [5]bool{}},
		{Workspace{Role: Owner}, [5]bool{}},
	} {
		for i, target := range targets {
			if tt.actor.CanManageRole(target) != tt.want[i] {
				t.Errorf("actor %+v cannot manage %q as expected", tt.actor, target)
			}
		}
	}
}

func TestProjectPublishing(t *testing.T) {
	workspace := func(role WorkspaceRole) Workspace { return Workspace{Active: true, Role: role} }
	tests := []struct {
		name    string
		project Project
		want    [3]bool // off, admins, managers
	}{
		{"workspace owner", Project{Workspace: workspace(Owner)}, [3]bool{false, true, true}},
		{"workspace admin", Project{Workspace: workspace(Admin)}, [3]bool{false, true, true}},
		{"disabled admin", Project{Workspace: Workspace{Role: Admin}}, [3]bool{}},
		{"project manager", Project{Workspace: workspace(Member), UserGrant: Manager}, [3]bool{false, false, true}},
		{"owning team lead", Project{Workspace: workspace(Member), OwningTeamRole: "lead"}, [3]bool{false, false, true}},
		{"contributor", Project{Workspace: workspace(Member), UserGrant: Contributor}, [3]bool{}},
		{"viewer", Project{Workspace: workspace(Member), WorkspaceVisible: true}, [3]bool{}},
		{"guest", Project{Workspace: workspace(Guest), UserGrant: Viewer}, [3]bool{}},
		{"guest with stale manager grant", Project{Workspace: workspace(Guest), UserGrant: Manager}, [3]bool{}},
	}
	for _, tt := range tests {
		got := [3]bool{tt.project.CanPublish("off"), tt.project.CanPublish("admins"), tt.project.CanPublish("managers")}
		if got != tt.want || tt.project.CanPublish("everyone") {
			t.Fatalf("%s: off/admins/managers = %v, want %v", tt.name, got, tt.want)
		}
	}
}

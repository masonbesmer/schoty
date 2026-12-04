package access

import "testing"

func TestProjectPermissions(t *testing.T) {
	org := func(role OrgRole) Organization { return Organization{Active: true, Role: role} }
	tests := []struct {
		name    string
		project Project
		want    [4]bool // read, administer, mutate issues, comment
	}{
		{"no membership", Project{Organization: org(""), OrganizationVisible: true, UserGrant: Manager}, [4]bool{}},
		{"disabled owner", Project{Organization: Organization{Role: Owner}, UserGrant: Manager}, [4]bool{}},
		{"org owner", Project{Organization: org(Owner)}, [4]bool{true, true, true, true}},
		{"org admin", Project{Organization: org(Admin)}, [4]bool{true, true, true, true}},
		{"private", Project{Organization: org(Member)}, [4]bool{}},
		{"org visible", Project{Organization: org(Member), OrganizationVisible: true}, [4]bool{true, false, false, false}},
		{"owning team member", Project{Organization: org(Member), OwningTeamRole: "member"}, [4]bool{true, false, true, true}},
		{"owning team lead", Project{Organization: org(Member), OwningTeamRole: "lead"}, [4]bool{true, true, true, true}},
		{"explicit viewer overrides member", Project{Organization: org(Member), OwningTeamRole: "member", UserGrant: Viewer}, [4]bool{true, false, false, false}},
		{"direct manager", Project{Organization: org(Member), UserGrant: Manager}, [4]bool{true, true, true, true}},
		{"grantee team", Project{Organization: org(Member), TeamGrants: []ProjectRole{Contributor}}, [4]bool{true, false, true, true}},
		{"highest explicit grant", Project{Organization: org(Member), UserGrant: Viewer, TeamGrants: []ProjectRole{GuestCommenter, Manager}}, [4]bool{true, true, true, true}},
		{"guest with stale team membership", Project{Organization: org(Guest), OrganizationVisible: true, OwningTeamRole: "lead", TeamGrants: []ProjectRole{Manager}}, [4]bool{}},
		{"guest with stale elevated grant", Project{Organization: org(Guest), UserGrant: Contributor}, [4]bool{}},
		{"guest viewer", Project{Organization: org(Guest), UserGrant: Viewer}, [4]bool{true, false, false, false}},
		{"guest commenter", Project{Organization: org(Guest), UserGrant: GuestCommenter}, [4]bool{true, false, false, true}},
		{"archived", Project{Organization: org(Owner), Archived: true}, [4]bool{true, true, false, false}},
		// A plugin's identity: only its direct viewer or contributor grant counts (ADR 0053).
		{"plugin without grant", Project{Organization: org(Member), GrantsOnly: true, OrganizationVisible: true, OwningTeamRole: "lead",
			TeamGrants: []ProjectRole{Manager}}, [4]bool{}},
		{"plugin viewer", Project{Organization: org(Member), GrantsOnly: true, UserGrant: Viewer, TeamGrants: []ProjectRole{Manager}}, [4]bool{true, false, false, false}},
		{"plugin contributor", Project{Organization: org(Member), GrantsOnly: true, UserGrant: Contributor}, [4]bool{true, false, true, true}},
		{"plugin with a manager grant", Project{Organization: org(Member), GrantsOnly: true, UserGrant: Manager}, [4]bool{}},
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

func TestOrganizationRoleAdministration(t *testing.T) {
	targets := []OrgRole{Owner, Admin, Member, Guest, "unknown"}
	for _, tt := range []struct {
		actor Organization
		want  [5]bool
	}{
		{Organization{Active: true, Role: Owner}, [5]bool{true, true, true, true, false}},
		{Organization{Active: true, Role: Admin}, [5]bool{false, false, true, true, false}},
		{Organization{Active: true, Role: Member}, [5]bool{}},
		{Organization{Active: true, Role: Guest}, [5]bool{}},
		{Organization{Role: Owner}, [5]bool{}},
	} {
		for i, target := range targets {
			if tt.actor.CanManageRole(target) != tt.want[i] {
				t.Errorf("actor %+v cannot manage %q as expected", tt.actor, target)
			}
		}
	}
}

func TestProjectPublishing(t *testing.T) {
	org := func(role OrgRole) Organization { return Organization{Active: true, Role: role} }
	tests := []struct {
		name    string
		project Project
		want    [3]bool // off, admins, managers
	}{
		{"org owner", Project{Organization: org(Owner)}, [3]bool{false, true, true}},
		{"org admin", Project{Organization: org(Admin)}, [3]bool{false, true, true}},
		{"disabled admin", Project{Organization: Organization{Role: Admin}}, [3]bool{}},
		{"project manager", Project{Organization: org(Member), UserGrant: Manager}, [3]bool{false, false, true}},
		{"owning team lead", Project{Organization: org(Member), OwningTeamRole: "lead"}, [3]bool{false, false, true}},
		{"contributor", Project{Organization: org(Member), UserGrant: Contributor}, [3]bool{}},
		{"viewer", Project{Organization: org(Member), OrganizationVisible: true}, [3]bool{}},
		{"guest", Project{Organization: org(Guest), UserGrant: Viewer}, [3]bool{}},
		{"guest with stale manager grant", Project{Organization: org(Guest), UserGrant: Manager}, [3]bool{}},
	}
	for _, tt := range tests {
		got := [3]bool{tt.project.CanPublish("off"), tt.project.CanPublish("admins"), tt.project.CanPublish("managers")}
		if got != tt.want || tt.project.CanPublish("everyone") {
			t.Fatalf("%s: off/admins/managers = %v, want %v", tt.name, got, tt.want)
		}
	}
}

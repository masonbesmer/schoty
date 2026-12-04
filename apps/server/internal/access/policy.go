// Package access decides permissions from current, tenant-scoped facts.
package access

type OrgRole string

const (
	Owner  OrgRole = "owner"
	Admin  OrgRole = "admin"
	Member OrgRole = "member"
	Guest  OrgRole = "guest"
)

type Organization struct {
	Active bool
	Role   OrgRole
}

func (o Organization) CanRead() bool {
	return o.Active && (o.Role == Owner || o.Role == Admin || o.Role == Member || o.Role == Guest)
}

func (o Organization) CanManage() bool {
	return o.Active && (o.Role == Owner || o.Role == Admin)
}

type ProjectRole string

const (
	Manager        ProjectRole = "manager"
	Contributor    ProjectRole = "contributor"
	Viewer         ProjectRole = "viewer"
	GuestCommenter ProjectRole = "guest-commenter"
)

type Project struct {
	Organization
	OrganizationVisible bool
	Archived            bool
	OwningTeamRole      string
	UserGrant           ProjectRole
	TeamGrants          []ProjectRole
	// GrantsOnly limits a plugin's service identity to its direct project grants: no
	// organization visibility, owning team or team grants (ADR 0053).
	GrantsOnly bool
}

func (p Project) EffectiveRole() ProjectRole {
	if !p.Organization.CanRead() {
		return ""
	}
	if p.GrantsOnly {
		if p.UserGrant == Viewer || p.UserGrant == Contributor {
			return p.UserGrant
		}
		return ""
	}
	if p.Organization.Role == Guest {
		if p.UserGrant.GuestAllowed() {
			return p.UserGrant
		}
		return ""
	}
	if p.Organization.CanManage() || p.OwningTeamRole == TeamLead {
		return Manager
	}

	best := p.UserGrant
	for _, role := range p.TeamGrants {
		if projectRank(role) > projectRank(best) {
			best = role
		}
	}
	if projectRank(best) > 0 {
		return best
	}
	if p.OwningTeamRole == TeamMember {
		return Contributor
	}
	if p.OrganizationVisible {
		return Viewer
	}
	return ""
}

func projectRank(role ProjectRole) int {
	switch role {
	case Manager:
		return 4
	case Contributor:
		return 3
	case GuestCommenter:
		return 2
	case Viewer:
		return 1
	default:
		return 0
	}
}

func (p Project) CanRead() bool { return p.EffectiveRole() != "" }

func (p Project) CanAdminister() bool { return p.EffectiveRole() == Manager }

// CanPublish decides "Public publish" (docs/03) under the organization's publicBoards
// setting: owners and admins when it is admins or managers, project managers only when it
// is managers. Archived projects are checked by the caller.
func (p Project) CanPublish(setting string) bool {
	switch setting {
	case "admins":
		return p.Organization.CanManage()
	case "managers":
		return p.CanAdminister()
	}
	return false
}

func (p Project) CanMutateIssues() bool {
	role := p.EffectiveRole()
	return !p.Archived && (role == Manager || role == Contributor)
}

func (p Project) CanComment() bool {
	role := p.EffectiveRole()
	return !p.Archived && (role == Manager || role == Contributor || role == GuestCommenter)
}

// CanManageRole controls both the current and proposed role in a membership change.
func (o Organization) CanManageRole(role OrgRole) bool {
	return o.CanManage() && (role == Member || role == Guest ||
		o.Role == Owner && (role == Owner || role == Admin))
}

const (
	TeamLead   = "lead"
	TeamMember = "member"
)

type Team struct {
	Organization
	Role string
}

func (t Team) CanRead() bool {
	return t.Organization.CanRead() && t.Organization.Role != Guest
}

func (t Team) CanReadRoster() bool {
	return t.CanRead() && (t.Organization.CanManage() || t.Role == TeamLead || t.Role == TeamMember)
}

func (t Team) CanAdminister() bool {
	return t.CanRead() && (t.Organization.CanManage() || t.Role == TeamLead)
}

func (t Team) CanChangeMember(old, next string) bool {
	return t.CanAdminister() && (t.Organization.CanManage() || old != TeamLead && next != TeamLead)
}

func (r ProjectRole) Valid() bool { return projectRank(r) > 0 }

func (r ProjectRole) GuestAllowed() bool { return r == Viewer || r == GuestCommenter }

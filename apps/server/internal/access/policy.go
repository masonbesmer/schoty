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
}

func (p Project) role() ProjectRole {
	if !p.Organization.CanRead() {
		return ""
	}
	if p.Organization.Role == Guest {
		if p.UserGrant == GuestCommenter || p.UserGrant == Viewer {
			return p.UserGrant
		}
		return ""
	}
	if p.Organization.CanManage() || p.OwningTeamRole == "lead" {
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
	if p.OwningTeamRole == "member" {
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

func (p Project) CanRead() bool { return p.role() != "" }

func (p Project) CanAdminister() bool { return p.role() == Manager }

func (p Project) CanMutateIssues() bool {
	role := p.role()
	return !p.Archived && (role == Manager || role == Contributor)
}

func (p Project) CanComment() bool {
	role := p.role()
	return !p.Archived && (role == Manager || role == Contributor || role == GuestCommenter)
}

// CanManageRole controls both the current and proposed role in a membership change.
func (o Organization) CanManageRole(role OrgRole) bool {
	return o.CanManage() && (role == Member || role == Guest ||
		o.Role == Owner && (role == Owner || role == Admin))
}

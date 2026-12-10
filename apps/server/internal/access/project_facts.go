package access

import "schoty/internal/db/sqlcdb"

// ProjectFromRow loads the same project policy for API access and event delivery.
func ProjectFromRow(row sqlcdb.ListProjectAccessRow, workspace Workspace) Project {
	p := Project{Workspace: workspace, WorkspaceVisible: row.Project.Visibility == "workspace", Archived: row.Project.ArchivedAt != nil,
		OwningTeamRole: row.OwningTeamRole, UserGrant: ProjectRole(row.UserGrant), GrantsOnly: row.GrantsOnly}
	for _, grant := range row.TeamGrants {
		p.TeamGrants = append(p.TeamGrants, ProjectRole(grant))
	}
	return p
}

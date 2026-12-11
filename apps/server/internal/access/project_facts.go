package access

import "schoty/internal/db/sqlcdb"

// ProjectFromRow loads the same project policy for API access and event delivery.
func ProjectFromRow(row sqlcdb.ListProjectAccessRow, workspace Workspace) Project {
	return Project{Workspace: workspace, WorkspaceVisible: row.Project.Visibility == "workspace", Archived: row.Project.ArchivedAt != nil,
		UserGrant: ProjectRole(row.UserGrant), GrantsOnly: row.GrantsOnly}
}

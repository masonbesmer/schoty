package access

import (
	"context"
	"errors"

	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// ViewPermissions only authorizes the saved query container. It does not grant
// access to any issue returned by the query.
func ViewPermissions(ctx context.Context, q *sqlcdb.Queries, actor uuid.UUID, workspace Workspace, view sqlcdb.SavedView) (read, edit bool, err error) {
	if view.OwnerID == nil || !workspace.CanRead() {
		return false, false, nil
	}
	switch view.Scope {
	case "personal":
		own := *view.OwnerID == actor
		return own, own, nil
	case "workspace":
		return workspace.Role != Guest, workspace.CanManage(), nil
	case "team":
		if view.TeamID == nil || workspace.Role == Guest {
			return false, false, nil
		}
		if _, err := q.GetTeam(ctx, sqlcdb.GetTeamParams{WorkspaceID: view.WorkspaceID, ID: *view.TeamID}); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return false, false, nil
			}
			return false, false, err
		}
		role, err := q.GetTeamRole(ctx, sqlcdb.GetTeamRoleParams{WorkspaceID: view.WorkspaceID, TeamID: *view.TeamID, UserID: actor})
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return false, false, err
		}
		team := Team{Workspace: workspace, Role: role}
		return team.CanReadRoster(), team.CanAdminister(), nil
	case "project":
		if view.ProjectID == nil {
			return false, false, nil
		}
		rows, err := q.ListProjectAccess(ctx, sqlcdb.ListProjectAccessParams{WorkspaceID: view.WorkspaceID, ActorID: actor, ProjectID: view.ProjectID, IncludeArchived: true, PageSize: 1})
		if err != nil || len(rows) == 0 {
			return false, false, err
		}
		project := ProjectFromRow(rows[0], workspace)
		return project.CanRead(), project.CanAdminister() && !project.Archived, nil
	default:
		return false, false, nil
	}
}

// DashboardPermissions applies the saved view rules to a dashboard's scope (ADR 0050):
// personal for its owner, project managers for a project, workspace admins.
func DashboardPermissions(ctx context.Context, q *sqlcdb.Queries, actor uuid.UUID, workspace Workspace, d sqlcdb.Dashboard) (read, edit bool, err error) {
	return ViewPermissions(ctx, q, actor, workspace, sqlcdb.SavedView{WorkspaceID: d.WorkspaceID, OwnerID: &d.OwnerID, Scope: d.Scope, ProjectID: d.ProjectID})
}

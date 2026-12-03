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
func ViewPermissions(ctx context.Context, q *sqlcdb.Queries, actor uuid.UUID, org Organization, view sqlcdb.SavedView) (read, edit bool, err error) {
	if view.OwnerID == nil || !org.CanRead() {
		return false, false, nil
	}
	switch view.Scope {
	case "personal":
		own := *view.OwnerID == actor
		return own, own, nil
	case "organization":
		return org.Role != Guest, org.CanManage(), nil
	case "team":
		if view.TeamID == nil || org.Role == Guest {
			return false, false, nil
		}
		if _, err := q.GetTeam(ctx, sqlcdb.GetTeamParams{OrgID: view.OrgID, ID: *view.TeamID}); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return false, false, nil
			}
			return false, false, err
		}
		role, err := q.GetTeamRole(ctx, sqlcdb.GetTeamRoleParams{OrgID: view.OrgID, TeamID: *view.TeamID, UserID: actor})
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return false, false, err
		}
		team := Team{Organization: org, Role: role}
		return team.CanReadRoster(), team.CanAdminister(), nil
	case "project":
		if view.ProjectID == nil {
			return false, false, nil
		}
		rows, err := q.ListProjectAccess(ctx, sqlcdb.ListProjectAccessParams{OrgID: view.OrgID, ActorID: actor, ProjectID: view.ProjectID, IncludeArchived: true, PageSize: 1})
		if err != nil || len(rows) == 0 {
			return false, false, err
		}
		project := ProjectFromRow(rows[0], org)
		return project.CanRead(), project.CanAdminister() && !project.Archived, nil
	default:
		return false, false, nil
	}
}

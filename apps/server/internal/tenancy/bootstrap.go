package tenancy

import (
	"context"

	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Bootstrap creates the starter workspace inside the guarded instance setup transaction.
func (s *Service) Bootstrap(ctx context.Context, tx pgx.Tx, owner uuid.UUID, meta AuditMeta) error {
	workspace, err := s.createWorkspace(ctx, tx, owner, meta, "workspace", "Workspace")
	if err != nil {
		return err
	}
	q := s.tenantTx(tx)
	team, err := q.CreateTeam(ctx, sqlcdb.CreateTeamParams{WorkspaceID: workspace.ID, Slug: "general", Name: "General"})
	if err != nil {
		return err
	}
	if err := q.CreateTeamMembership(ctx, sqlcdb.CreateTeamMembershipParams{WorkspaceID: workspace.ID, TeamID: team.ID, UserID: owner, Role: "lead"}); err != nil {
		return err
	}
	if err := record(ctx, q, owner, meta, workspace.ID, "team.created", "team", team.ID, team.Version); err != nil {
		return err
	}
	project, err := q.CreateProject(ctx, sqlcdb.CreateProjectParams{WorkspaceID: workspace.ID, OwningTeamID: team.ID, Slug: "starter", Key: "START", Name: "Starter", Visibility: "private"})
	if err != nil {
		return err
	}
	if err := q.CreateProjectCounter(ctx, sqlcdb.CreateProjectCounterParams{WorkspaceID: workspace.ID, ProjectID: project.ID}); err != nil {
		return err
	}
	return record(ctx, q, owner, meta, workspace.ID, "project.created", "project", project.ID, project.Version)
}

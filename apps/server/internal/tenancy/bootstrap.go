package tenancy

import (
	"context"

	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Bootstrap creates the starter workspace inside the guarded instance setup transaction.
func (s *Service) Bootstrap(ctx context.Context, tx pgx.Tx, owner uuid.UUID, meta AuditMeta) error {
	org, err := s.createOrganization(ctx, tx, owner, meta, "workspace", "Workspace")
	if err != nil {
		return err
	}
	q := s.tenantTx(tx)
	team, err := q.CreateTeam(ctx, sqlcdb.CreateTeamParams{OrgID: org.ID, Slug: "general", Name: "General"})
	if err != nil {
		return err
	}
	if err := q.CreateTeamMembership(ctx, sqlcdb.CreateTeamMembershipParams{OrgID: org.ID, TeamID: team.ID, UserID: owner, Role: "lead"}); err != nil {
		return err
	}
	if err := record(ctx, q, owner, meta, org.ID, "team.created", "team", team.ID, team.Version); err != nil {
		return err
	}
	project, err := q.CreateProject(ctx, sqlcdb.CreateProjectParams{OrgID: org.ID, OwningTeamID: team.ID, Slug: "starter", Key: "START", Name: "Starter", Visibility: "private"})
	if err != nil {
		return err
	}
	if err := q.CreateProjectCounter(ctx, sqlcdb.CreateProjectCounterParams{OrgID: org.ID, ProjectID: project.ID}); err != nil {
		return err
	}
	return record(ctx, q, owner, meta, org.ID, "project.created", "project", project.ID, project.Version)
}

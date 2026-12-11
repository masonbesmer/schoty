package tenancy

import (
	"context"

	"schoty/internal/access"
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
	project, err := q.CreateProject(ctx, sqlcdb.CreateProjectParams{WorkspaceID: workspace.ID, Slug: "starter", Key: "START", Name: "Starter", Visibility: "private"})
	if err != nil {
		return err
	}
	// The owner manages the project they create (ADR 0083), as CreateProject gives.
	if _, err := q.InsertProjectGrant(ctx, sqlcdb.InsertProjectGrantParams{WorkspaceID: workspace.ID, ProjectID: project.ID, UserID: owner, Role: string(access.Manager)}); err != nil {
		return err
	}
	if err := q.CreateProjectCounter(ctx, sqlcdb.CreateProjectCounterParams{WorkspaceID: workspace.ID, ProjectID: project.ID}); err != nil {
		return err
	}
	if _, err := q.CreateDefaultBoard(ctx, sqlcdb.CreateDefaultBoardParams{WorkspaceID: workspace.ID, ProjectID: project.ID, OwnerID: owner}); err != nil {
		return err
	}
	return record(ctx, q, owner, meta, workspace.ID, "project.created", "project", project.ID, project.Version)
}

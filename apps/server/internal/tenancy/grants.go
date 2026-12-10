package tenancy

import (
	"cmp"
	"context"
	"errors"

	"schoty/internal/access"
	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

var (
	ErrGrantTarget = errors.New("tenancy: expected one grant target")
	ErrGrantExists = errors.New("tenancy: grant already exists")
)

type GrantPage struct {
	Items      []sqlcdb.ProjectGrant
	NextCursor *string
	Version    int64
}

func (s *Service) ListProjectGrants(ctx context.Context, actor, workspace, project uuid.UUID, cursor *string, limit int32) (GrantPage, error) {
	after, err := pageStart(cursor, limit)
	if err != nil {
		return GrantPage{}, err
	}
	var result GrantPage
	err = s.inProject(ctx, actor, workspace, project, false, func(q *tenantTx, current Project) error {
		if !current.Policy.CanAdminister() {
			return ErrForbidden
		}
		rows, err := q.ListProjectGrants(ctx, sqlcdb.ListProjectGrantsParams{WorkspaceID: workspace, ProjectID: project, AfterID: after, PageSize: limit + 1})
		if err != nil {
			return err
		}
		if len(rows) > int(limit) {
			rows = rows[:limit]
			result.NextCursor = encodeCursor(rows[limit-1].ID)
		}
		result.Items, result.Version = rows, current.Version
		return nil
	})
	return result, err
}

func (s *Service) CreateProjectGrant(ctx context.Context, actor uuid.UUID, input sqlcdb.InsertProjectGrantParams, meta AuditMeta, tag *string) (sqlcdb.ProjectGrant, int64, error) {
	var result sqlcdb.ProjectGrant
	var version int64
	workspace, project := input.WorkspaceID, input.ProjectID
	err := s.inProject(ctx, actor, workspace, project, true, func(q *tenantTx, current Project) error {
		if err := manageProject(current, tag); err != nil {
			return err
		}
		if (input.UserID == nil) == (input.TeamID == nil) {
			return ErrGrantTarget
		}
		role := access.ProjectRole(input.Role)
		if !role.Valid() {
			return ErrInvalidRole
		}
		if err := validateGrantTarget(ctx, q, input, role); err != nil {
			return err
		}
		var err error
		result, err = q.InsertProjectGrant(ctx, input)
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			return ErrGrantExists
		}
		if err != nil {
			return err
		}
		version, err = recordGrantChange(ctx, q, actor, meta, workspace, project, "project.grant_created")
		return err
	})
	return result, version, err
}

func (s *Service) RevokeProjectGrant(ctx context.Context, actor, workspace, project, grant uuid.UUID, meta AuditMeta, tag *string) (int64, error) {
	var version int64
	err := s.inProject(ctx, actor, workspace, project, true, func(q *tenantTx, current Project) error {
		if err := manageProject(current, tag); err != nil {
			return err
		}
		n, err := q.DeleteProjectGrant(ctx, sqlcdb.DeleteProjectGrantParams{WorkspaceID: workspace, ProjectID: project, ID: grant})
		if err != nil {
			return err
		}
		if n == 0 {
			return ErrNotFound
		}
		version, err = recordGrantChange(ctx, q, actor, meta, workspace, project, "project.grant_revoked")
		return err
	})
	return version, err
}

func validateGrantTarget(ctx context.Context, q *tenantTx, input sqlcdb.InsertProjectGrantParams, role access.ProjectRole) error {
	if input.TeamID != nil {
		_, err := getTeam(ctx, q, input.WorkspaceID, *input.TeamID)
		return err
	}
	member, err := q.GetWorkspaceMember(ctx, sqlcdb.GetWorkspaceMemberParams{WorkspaceID: input.WorkspaceID, UserID: *input.UserID})
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	if !member.Active || member.Role == string(access.Guest) && !role.GuestAllowed() {
		return ErrIneligibleMember
	}
	// A plugin's grants are its install's (PATCH /plugins/{install}).
	if managed, err := pluginIdentity(ctx, q, input.WorkspaceID, *input.UserID); err != nil || managed {
		return cmp.Or(err, ErrIneligibleMember)
	}
	return nil
}

func recordGrantChange(ctx context.Context, q *tenantTx, actor uuid.UUID, meta AuditMeta, workspace, project uuid.UUID, action string) (int64, error) {
	version, err := q.BumpProjectVersion(ctx, sqlcdb.BumpProjectVersionParams{WorkspaceID: workspace, ID: project})
	if err != nil {
		return 0, err
	}
	return version, record(ctx, q, actor, meta, workspace, action, "project", project, version)
}

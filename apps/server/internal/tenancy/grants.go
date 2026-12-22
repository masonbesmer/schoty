package tenancy

import (
	"cmp"
	"context"
	"errors"

	"schoty/internal/access"
	"schoty/internal/api"
	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

var ErrGrantExists = errors.New("tenancy: grant already exists")

type GrantPage struct {
	Items      []sqlcdb.ProjectGrant
	NextCursor *string
	Version    int64
	// Plugins names the installed plugins whose service identities hold grants here (ADR 0053), by user id.
	Plugins map[uuid.UUID]string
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
		result.Plugins = map[uuid.UUID]string{}
		plugins, err := q.tx.Query(ctx, `SELECT p.user_id, u.display_name FROM plugin_installs p JOIN users u ON u.id = p.user_id
			WHERE p.workspace_id = $1 AND p.uninstalled_at IS NULL`, workspace)
		if err != nil {
			return err
		}
		var user uuid.UUID
		var name string
		_, err = pgx.ForEachRow(plugins, []any{&user, &name}, func() error { result.Plugins[user] = name; return nil })
		return err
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
		version, err = recordGrantChange(ctx, q, actor, meta, workspace, project, "project.grant_created", result.UserID, input.Role)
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
		// Who held which role, for the audit record.
		var holder uuid.UUID
		var role string
		err := q.tx.QueryRow(ctx, `SELECT user_id, role FROM project_grants WHERE workspace_id = $1 AND project_id = $2 AND id = $3`, workspace, project, grant).Scan(&holder, &role)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		} else if err != nil {
			return err
		}
		n, err := q.DeleteProjectGrant(ctx, sqlcdb.DeleteProjectGrantParams{WorkspaceID: workspace, ProjectID: project, ID: grant})
		if err != nil {
			return err
		}
		if n == 0 {
			return ErrNotFound
		}
		version, err = recordGrantChange(ctx, q, actor, meta, workspace, project, "project.grant_revoked", holder, role)
		return err
	})
	return version, err
}

func validateGrantTarget(ctx context.Context, q *tenantTx, input sqlcdb.InsertProjectGrantParams, role access.ProjectRole) error {
	member, err := q.GetWorkspaceMember(ctx, sqlcdb.GetWorkspaceMemberParams{WorkspaceID: input.WorkspaceID, UserID: input.UserID})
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
	if managed, err := pluginIdentity(ctx, q, input.WorkspaceID, input.UserID); err != nil || managed {
		return cmp.Or(err, ErrIneligibleMember)
	}
	return nil
}

// recordGrantChange bumps the project and records who gained or lost which role on it.
func recordGrantChange(ctx context.Context, q *tenantTx, actor uuid.UUID, meta AuditMeta, workspace, project uuid.UUID, action string, user uuid.UUID, role string) (int64, error) {
	version, err := q.BumpProjectVersion(ctx, sqlcdb.BumpProjectVersionParams{WorkspaceID: workspace, ID: project})
	if err != nil {
		return 0, err
	}
	return version, recordDetails(ctx, q, actor, meta, workspace, action, "project", project, &version, map[string]any{"userId": user, "role": role})
}

// ListGrantableUsers lists the people the caller may grant access to a project they administer
// (ADR 0103): active members and guests by id, display name and workspace role, never email.
func (s *Service) ListGrantableUsers(ctx context.Context, actor, workspace, project uuid.UUID, cursor *string, limit int32) (api.GrantableUserPage, error) {
	page := api.GrantableUserPage{Items: []api.GrantableUser{}}
	after, err := pageStart(cursor, limit)
	if err != nil {
		return page, err
	}
	err = s.inProject(ctx, actor, workspace, project, false, func(q *tenantTx, current Project) error {
		if !current.Policy.CanAdminister() {
			return ErrForbidden
		}
		rows, err := q.ListGrantableUsers(ctx, sqlcdb.ListGrantableUsersParams{WorkspaceID: workspace, AfterID: after, PageSize: limit + 1})
		if err != nil {
			return err
		}
		if len(rows) > int(limit) {
			rows = rows[:limit]
			page.NextCursor = encodeCursor(rows[limit-1].UserID)
		}
		for _, row := range rows {
			page.Items = append(page.Items, api.GrantableUser{Id: row.UserID, DisplayName: row.DisplayName, Role: api.WorkspaceRole(row.Role), Kind: api.GrantableUserKind(row.Kind)})
		}
		return nil
	})
	return page, err
}

// UpdateProjectGrant changes a grant's role in place (ADR 0103): the same checks as granting the
// new role, in one transaction, so the person never loses access in between. The same role
// returns the grant without a new version or audit row.
func (s *Service) UpdateProjectGrant(ctx context.Context, actor, workspace, project, grant uuid.UUID, role string, meta AuditMeta, tag *string) (sqlcdb.ProjectGrant, int64, error) {
	var result sqlcdb.ProjectGrant
	var version int64
	err := s.inProject(ctx, actor, workspace, project, true, func(q *tenantTx, current Project) error {
		if err := manageProject(current, tag); err != nil {
			return err
		}
		next := access.ProjectRole(role)
		if !next.Valid() {
			return ErrInvalidRole
		}
		err := q.tx.QueryRow(ctx, `SELECT workspace_id, id, project_id, user_id, role, created_at FROM project_grants
			WHERE workspace_id = $1 AND project_id = $2 AND id = $3 FOR UPDATE`, workspace, project, grant).
			Scan(&result.WorkspaceID, &result.ID, &result.ProjectID, &result.UserID, &result.Role, &result.CreatedAt)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		} else if err != nil {
			return err
		}
		version = current.Version
		if result.Role == role {
			return nil
		}
		target := sqlcdb.InsertProjectGrantParams{WorkspaceID: workspace, ProjectID: project, UserID: result.UserID, Role: role}
		if err := validateGrantTarget(ctx, q, target, next); err != nil {
			return err
		}
		from := result.Role
		if result, err = q.UpdateProjectGrantRole(ctx, sqlcdb.UpdateProjectGrantRoleParams{Role: role, WorkspaceID: workspace, ProjectID: project, ID: grant}); err != nil {
			return err
		}
		if version, err = q.BumpProjectVersion(ctx, sqlcdb.BumpProjectVersionParams{WorkspaceID: workspace, ID: project}); err != nil {
			return err
		}
		return recordDetails(ctx, q, actor, meta, workspace, "project.grant_updated", "project", project, &version,
			map[string]any{"userId": result.UserID, "from": from, "to": role})
	})
	return result, version, err
}

package tenancy

import (
	"context"
	"errors"
	"regexp"

	"schoty/internal/access"
	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"
)

var (
	ErrInvalidProjectKey = errors.New("tenancy: invalid project key")
	ErrProjectKeyTaken   = errors.New("tenancy: project key already in use")
	ErrInvalidVisibility = errors.New("tenancy: invalid project visibility")
	ErrEmptyProjectPatch = errors.New("tenancy: empty project patch")
	ErrIneligibleMember  = errors.New("tenancy: ineligible member")
)

const (
	privateProject   = "private"
	workspaceProject = "workspace"
)

var projectKeyPattern = regexp.MustCompile(`^[A-Z][A-Z0-9]{1,9}$`)

type Project struct {
	sqlcdb.Project
	Policy access.Project
}

type ProjectPage struct {
	Items      []Project
	NextCursor *string
}

type ProjectCreate struct {
	Name, Slug, Key string
	Visibility      *string
}

type ProjectUpdate struct {
	Name, Visibility *string
	// DefaultAssignee, if set, replaces the default assignee; nil inside means none (ADR 0204).
	DefaultAssignee *DefaultAssigneeChange
}

type DefaultAssigneeChange struct{ ID *uuid.UUID }

func (s *Service) ListProjects(ctx context.Context, actor, workspace uuid.UUID, cursor *string, limit int32, includeArchived bool) (ProjectPage, error) {
	after, err := pageStart(cursor, limit)
	if err != nil {
		return ProjectPage{}, err
	}
	var page ProjectPage
	err = s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		const batch = 100
		params := sqlcdb.ListProjectAccessParams{ActorID: actor, WorkspaceID: workspace, AfterID: after, IncludeArchived: includeArchived, PageSize: batch}
		for {
			rows, err := q.ListProjectAccess(ctx, params)
			if err != nil {
				return err
			}
			for _, row := range rows {
				project := projectWithAccess(row, current.policy())
				if !project.Policy.CanRead() {
					continue
				}
				if len(page.Items) == int(limit) {
					page.NextCursor = encodeCursor(page.Items[limit-1].ID)
					return nil
				}
				page.Items = append(page.Items, project)
			}
			if len(rows) < batch {
				return nil
			}
			params.AfterID = rows[len(rows)-1].Project.ID
		}
	})
	return page, err
}

func (s *Service) GetProject(ctx context.Context, actor, workspace, project uuid.UUID) (Project, error) {
	var result Project
	err := s.inProject(ctx, actor, workspace, project, false, func(_ *tenantTx, row Project) error {
		result = row
		return nil
	})
	return result, err
}

func (s *Service) CreateProject(ctx context.Context, actor, workspace uuid.UUID, meta AuditMeta, input ProjectCreate) (Project, error) {
	var result Project
	err := s.inWorkspace(ctx, actor, workspace, true, getWorkspace, func(q *tenantTx, current Workspace) error {
		if !current.policy().CanManage() {
			return ErrForbidden
		}
		if !slugPattern.MatchString(input.Slug) {
			return ErrInvalidSlug
		}
		if !projectKeyPattern.MatchString(input.Key) {
			return ErrInvalidProjectKey
		}
		name, err := normalizeName(input.Name, "")
		if err != nil {
			return err
		}
		visibility := privateProject
		if input.Visibility != nil {
			visibility = *input.Visibility
		}
		if !validVisibility(visibility) {
			return ErrInvalidVisibility
		}

		row, err := q.CreateProject(ctx, sqlcdb.CreateProjectParams{WorkspaceID: workspace,
			Name: name, Slug: input.Slug, Key: input.Key, Visibility: visibility})
		if err = projectCreateError(err); err != nil {
			return err
		}
		if err := q.CreateProjectCounter(ctx, sqlcdb.CreateProjectCounterParams{WorkspaceID: workspace, ProjectID: row.ID}); err != nil {
			return err
		}
		// The creator manages the project even after losing workspace administration (ADR 0083).
		if _, err := q.InsertProjectGrant(ctx, sqlcdb.InsertProjectGrantParams{WorkspaceID: workspace, ProjectID: row.ID, UserID: actor, Role: string(access.Manager)}); err != nil {
			return err
		}
		// Every project has a default board (ADR 0083).
		if _, err := q.CreateDefaultBoard(ctx, sqlcdb.CreateDefaultBoardParams{WorkspaceID: workspace, ProjectID: row.ID, OwnerID: actor}); err != nil {
			return err
		}
		result = projectWithAccess(sqlcdb.ListProjectAccessRow{Project: row, UserGrant: string(access.Manager)}, current.policy())
		return record(ctx, q, actor, meta, workspace, "project.created", "project", row.ID, row.Version)
	})
	return result, err
}

func (s *Service) UpdateProject(ctx context.Context, actor, workspace, project uuid.UUID, meta AuditMeta, input ProjectUpdate, tag *string) (Project, error) {
	var result Project
	err := s.inProject(ctx, actor, workspace, project, true, func(q *tenantTx, current Project) error {
		if err := manageProject(current, tag); err != nil {
			return err
		}
		if input.Name == nil && input.Visibility == nil && input.DefaultAssignee == nil {
			return ErrEmptyProjectPatch
		}
		name, visibility, assignee := current.Name, current.Visibility, current.DefaultAssigneeID
		if input.Name != nil {
			var err error
			name, err = normalizeName(*input.Name, current.Name)
			if err != nil {
				return err
			}
		}
		if input.Visibility != nil {
			visibility = *input.Visibility
			if !validVisibility(visibility) {
				return ErrInvalidVisibility
			}
		}
		if input.DefaultAssignee != nil {
			assignee = input.DefaultAssignee.ID
		}
		reassigned := !sameID(assignee, current.DefaultAssigneeID)
		result = current
		if name == current.Name && visibility == current.Visibility && !reassigned {
			return nil
		}
		row, err := q.UpdateProjectSettings(ctx, sqlcdb.UpdateProjectSettingsParams{WorkspaceID: workspace, ID: project, Name: name, Visibility: visibility, DefaultAssigneeID: assignee})
		if err != nil {
			return defaultAssigneeError(err)
		}
		if reassigned && assignee != nil {
			// After the update, so that a visibility changed with it counts; an error undoes both.
			m := issueMutation{q: q, actor: actor, workspace: workspace}
			if ok, err := m.assignable(ctx, project, *assignee); err != nil {
				return err
			} else if !ok {
				return errDefaultAssignee
			}
		}
		result.Project = row
		result.Policy.WorkspaceVisible = visibility == workspaceProject
		details := map[string]any{"name": name != current.Name}
		if visibility != current.Visibility {
			details["visibility"] = map[string]string{"from": current.Visibility, "to": visibility}
		}
		if reassigned {
			details["defaultAssignee"] = map[string]*uuid.UUID{"from": current.DefaultAssigneeID, "to": assignee}
		}
		return recordDetails(ctx, q, actor, meta, workspace, "project.updated", "project", project, &row.Version, details)
	})
	return result, err
}

func (s *Service) SetProjectArchived(ctx context.Context, actor, workspace, project uuid.UUID, meta AuditMeta, archive bool, tag *string) (Project, error) {
	var result Project
	err := s.inProject(ctx, actor, workspace, project, true, func(q *tenantTx, current Project) error {
		if err := manageProject(current, tag); err != nil {
			return err
		}
		result = current
		if current.Policy.Archived == archive {
			return nil
		}
		row, err := q.SetProjectArchiveState(ctx, sqlcdb.SetProjectArchiveStateParams{WorkspaceID: workspace, ID: project, Archive: archive})
		if err != nil {
			return err
		}
		action := "project.restored"
		if archive {
			action = "project.archived"
		}
		result.Project, result.Policy.Archived = row, archive
		return recordDetails(ctx, q, actor, meta, workspace, action, "project", project, &row.Version, map[string]any{"key": row.Key, "name": row.Name})
	})
	return result, err
}

func (s *Service) inProject(ctx context.Context, actor, workspace, id uuid.UUID, write bool, fn func(*tenantTx, Project) error) error {
	return s.inWorkspace(ctx, actor, workspace, write, getWorkspace, func(q *tenantTx, current Workspace) error {
		project, err := getProject(ctx, q, actor, workspace, id, current.policy())
		if err != nil {
			return err
		}
		return fn(q, project)
	})
}

func getProject(ctx context.Context, q *tenantTx, actor, workspace, id uuid.UUID, policy access.Workspace) (Project, error) {
	rows, err := q.ListProjectAccess(ctx, sqlcdb.ListProjectAccessParams{
		ActorID: actor, WorkspaceID: workspace, ProjectID: &id, IncludeArchived: true, PageSize: 1,
	})
	if err != nil {
		return Project{}, err
	}
	if len(rows) == 0 {
		return Project{}, ErrNotFound
	}
	project := projectWithAccess(rows[0], policy)
	if !project.Policy.CanRead() {
		return Project{}, ErrNotFound
	}
	return project, nil
}

func projectWithAccess(row sqlcdb.ListProjectAccessRow, workspace access.Workspace) Project {
	return Project{Project: row.Project, Policy: access.ProjectFromRow(row, workspace)}
}

func manageProject(p Project, tag *string) error {
	if !p.Policy.CanAdminister() {
		return ErrForbidden
	}
	return checkVersion(tag, p.Version)
}

func validVisibility(v string) bool {
	return v == privateProject || v == workspaceProject
}

var errDefaultAssignee = IssueFieldError{Field: "defaultAssigneeId", Code: "invalid_assignee", Message: "Choose someone who can be assigned issues in this project."}

// defaultAssigneeError names the field when the person is no member of the workspace at all.
func defaultAssigneeError(err error) error {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23503" && pgErr.ConstraintName == "projects_default_assignee_fkey" {
		return errDefaultAssignee
	}
	return err
}

func projectCreateError(err error) error {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		switch pgErr.ConstraintName {
		case "projects_workspace_id_key_key":
			return ErrProjectKeyTaken
		case "projects_workspace_id_slug_key":
			return ErrSlugTaken
		}
	}
	return err
}

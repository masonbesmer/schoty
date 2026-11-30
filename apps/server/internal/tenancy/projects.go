package tenancy

import (
	"context"
	"errors"
	"regexp"

	"atlas/internal/access"
	"atlas/internal/db/sqlcdb"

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
	privateProject      = "private"
	organizationProject = "organization"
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
	OwningTeamID    uuid.UUID
	Name, Slug, Key string
	Visibility      *string
}

type ProjectUpdate struct {
	Name, Visibility *string
	OwningTeamID     *uuid.UUID
}

func (s *Service) ListProjects(ctx context.Context, actor, org uuid.UUID, cursor *string, limit int32, includeArchived bool) (ProjectPage, error) {
	after, err := pageStart(cursor, limit)
	if err != nil {
		return ProjectPage{}, err
	}
	var page ProjectPage
	err = s.inOrganization(ctx, actor, org, false, getOrganization, func(q *sqlcdb.Queries, current Organization) error {
		const batch = 100
		params := sqlcdb.ListProjectAccessParams{ActorID: actor, OrgID: org, AfterID: after, IncludeArchived: includeArchived, PageSize: batch}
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

func (s *Service) GetProject(ctx context.Context, actor, org, project uuid.UUID) (Project, error) {
	var result Project
	err := s.inProject(ctx, actor, org, project, false, func(_ *sqlcdb.Queries, row Project) error {
		result = row
		return nil
	})
	return result, err
}

func (s *Service) CreateProject(ctx context.Context, actor, org uuid.UUID, meta AuditMeta, input ProjectCreate) (Project, error) {
	var result Project
	err := s.inOrganization(ctx, actor, org, true, getOrganization, func(q *sqlcdb.Queries, current Organization) error {
		team := access.Team{Organization: current.policy()}
		if !team.CanRead() {
			return ErrForbidden
		}
		if _, err := getTeam(ctx, q, org, input.OwningTeamID); err != nil {
			return err
		}
		var err error
		team.Role, err = teamRole(ctx, q, org, input.OwningTeamID, actor)
		if err != nil {
			return err
		}
		if !team.CanAdminister() {
			return ErrForbidden
		}
		if !slugPattern.MatchString(input.Slug) {
			return ErrInvalidSlug
		}
		if !projectKeyPattern.MatchString(input.Key) {
			return ErrInvalidProjectKey
		}
		name, err := normalizeName(input.Name)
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

		row, err := q.CreateProject(ctx, sqlcdb.CreateProjectParams{OrgID: org, OwningTeamID: input.OwningTeamID,
			Name: name, Slug: input.Slug, Key: input.Key, Visibility: visibility})
		if err = projectCreateError(err); err != nil {
			return err
		}
		if err := q.CreateProjectCounter(ctx, sqlcdb.CreateProjectCounterParams{OrgID: org, ProjectID: row.ID}); err != nil {
			return err
		}
		result = projectWithAccess(sqlcdb.ListProjectAccessRow{Project: row, OwningTeamRole: team.Role}, current.policy())
		return record(ctx, q, actor, meta, org, "project.created", "project", row.ID, row.Version)
	})
	return result, err
}

func (s *Service) UpdateProject(ctx context.Context, actor, org, project uuid.UUID, meta AuditMeta, input ProjectUpdate, tag *string) (Project, error) {
	var result Project
	err := s.inProject(ctx, actor, org, project, true, func(q *sqlcdb.Queries, current Project) error {
		if err := manageProject(current, tag); err != nil {
			return err
		}
		if input.Name == nil && input.Visibility == nil && input.OwningTeamID == nil {
			return ErrEmptyProjectPatch
		}
		name, visibility, team := current.Name, current.Visibility, current.OwningTeamID
		if input.Name != nil {
			var err error
			name, err = normalizeName(*input.Name)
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
		if input.OwningTeamID != nil && *input.OwningTeamID != team {
			if !current.Policy.Organization.CanManage() {
				return ErrForbidden
			}
			team = *input.OwningTeamID
			if _, err := getTeam(ctx, q, org, team); err != nil {
				return err
			}
		}
		result = current
		if name == current.Name && visibility == current.Visibility && team == current.OwningTeamID {
			return nil
		}
		row, err := q.UpdateProjectSettings(ctx, sqlcdb.UpdateProjectSettingsParams{OrgID: org, ID: project, Name: name, Visibility: visibility, OwningTeamID: team})
		if err != nil {
			return err
		}
		result.Project = row
		result.Policy.OrganizationVisible = visibility == organizationProject
		return record(ctx, q, actor, meta, org, "project.updated", "project", project, row.Version)
	})
	return result, err
}

func (s *Service) SetProjectArchived(ctx context.Context, actor, org, project uuid.UUID, meta AuditMeta, archive bool, tag *string) (Project, error) {
	var result Project
	err := s.inProject(ctx, actor, org, project, true, func(q *sqlcdb.Queries, current Project) error {
		if err := manageProject(current, tag); err != nil {
			return err
		}
		result = current
		if current.Policy.Archived == archive {
			return nil
		}
		row, err := q.SetProjectArchiveState(ctx, sqlcdb.SetProjectArchiveStateParams{OrgID: org, ID: project, Archive: archive})
		if err != nil {
			return err
		}
		action := "project.restored"
		if archive {
			action = "project.archived"
		}
		result.Project, result.Policy.Archived = row, archive
		return record(ctx, q, actor, meta, org, action, "project", project, row.Version)
	})
	return result, err
}

func (s *Service) inProject(ctx context.Context, actor, org, id uuid.UUID, write bool, fn func(*sqlcdb.Queries, Project) error) error {
	return s.inOrganization(ctx, actor, org, write, getOrganization, func(q *sqlcdb.Queries, current Organization) error {
		rows, err := q.ListProjectAccess(ctx, sqlcdb.ListProjectAccessParams{ActorID: actor, OrgID: org, ProjectID: &id, IncludeArchived: true, PageSize: 1})
		if err != nil {
			return err
		}
		if len(rows) == 0 {
			return ErrNotFound
		}
		project := projectWithAccess(rows[0], current.policy())
		if !project.Policy.CanRead() {
			return ErrNotFound
		}
		return fn(q, project)
	})
}

func projectWithAccess(row sqlcdb.ListProjectAccessRow, org access.Organization) Project {
	p := access.Project{Organization: org, OrganizationVisible: row.Project.Visibility == organizationProject, Archived: row.Project.ArchivedAt != nil,
		OwningTeamRole: row.OwningTeamRole, UserGrant: access.ProjectRole(row.UserGrant)}
	for _, grant := range row.TeamGrants {
		p.TeamGrants = append(p.TeamGrants, access.ProjectRole(grant))
	}
	return Project{Project: row.Project, Policy: p}
}

func manageProject(p Project, tag *string) error {
	if !p.Policy.CanAdminister() {
		return ErrForbidden
	}
	return checkVersion(tag, p.Version)
}

func validVisibility(v string) bool {
	return v == privateProject || v == organizationProject
}

func projectCreateError(err error) error {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		switch pgErr.ConstraintName {
		case "projects_org_id_key_key":
			return ErrProjectKeyTaken
		case "projects_org_id_slug_key":
			return ErrSlugTaken
		}
	}
	return err
}

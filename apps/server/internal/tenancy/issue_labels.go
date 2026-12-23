package tenancy

import (
	"schoty/internal/access"

	"context"
	"errors"
	"strings"
	"unicode/utf8"

	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"
)

// LabelNameError refuses a label whose name one the same people see already has, in any letter
// case: in the same place, or in the workspace for a project's label and the other way round
// (P05-002). Labels that shared a name before stay.
type LabelNameError struct {
	// Elsewhere is true when the other label is in the other scope; Project whose scope was asked for.
	Elsewhere, Project bool
}

func (LabelNameError) Error() string { return "issue: label name in use" }

// Title says it for people.
func (e LabelNameError) Title() string {
	switch {
	case !e.Elsewhere && e.Project:
		return "This project already has a label with that name."
	case !e.Elsewhere:
		return "The workspace already has a label with that name."
	case e.Project:
		return "The workspace already has a label with that name, and it works in this project too. Use it, or choose another name."
	default:
		return "A project already has a label with that name. Choose another name, so pickers do not show two alike."
	}
}

type IssueLabelPage struct {
	Items      []sqlcdb.Label
	NextCursor *string
}

func (s *Service) ListIssueLabels(ctx context.Context, actor, workspace uuid.UUID, project *uuid.UUID, cursor *string, limit int32) (IssueLabelPage, error) {
	after, err := pageStart(cursor, limit)
	if err != nil {
		return IssueLabelPage{}, err
	}
	page := IssueLabelPage{Items: []sqlcdb.Label{}}
	err = s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		if project != nil {
			if _, err := getProject(ctx, q, actor, workspace, *project, current.policy()); err != nil {
				return err
			}
		} else if current.policy().Role == access.Guest {
			// Same rule as search: a guest without readable projects sees no workspace labels.
			projects, _, err := issueProjects(ctx, q, actor, workspace, current.policy(), nil, false)
			if err != nil || len(projects) == 0 {
				return err
			}
		}
		rows, err := q.ListIssueLabels(ctx, sqlcdb.ListIssueLabelsParams{WorkspaceID: workspace, ProjectID: project, AfterID: after, PageSize: limit + 1})
		if err != nil {
			return err
		}
		if len(rows) > int(limit) {
			rows = rows[:limit]
			page.NextCursor = encodeCursor(rows[limit-1].ID)
		}
		if len(rows) != 0 {
			page.Items = rows
		}
		return nil
	})
	return page, err
}

func (s *Service) CreateIssueLabel(ctx context.Context, actor, workspace uuid.UUID, meta AuditMeta, project *uuid.UUID, name string) (sqlcdb.Label, error) {
	var result sqlcdb.Label
	err := s.inWorkspace(ctx, actor, workspace, true, getWorkspace, func(q *tenantTx, current Workspace) error {
		allowed := current.policy().CanManage()
		if project != nil {
			p, err := getProject(ctx, q, actor, workspace, *project, current.policy())
			if err != nil {
				return err
			}
			allowed = p.Policy.CanAdminister() && !p.Policy.Archived
		}
		if !allowed {
			return ErrForbidden
		}
		name = strings.TrimSpace(name)
		if name == "" || utf8.RuneCountInString(name) > 100 {
			return IssueFieldError{Field: "name", Code: "invalid_name", Message: "Enter a name of 1 to 100 characters."}
		}
		if err := lineText("name", name, ""); err != nil {
			return err
		}
		// Only the workspace's write lock keeps two scopes apart: the unique index covers one. A deleted project's labels
		// do not count: nobody can see or change them.
		var elsewhere bool
		if err := q.tx.QueryRow(ctx, `SELECT EXISTS (SELECT FROM labels l
				LEFT JOIN projects p ON (p.workspace_id, p.id) = (l.workspace_id, l.project_id)
			WHERE l.workspace_id = $1 AND (l.project_id IS NULL) <> $2 AND lower(l.name) = lower($3) AND p.deleted_at IS NULL)`,
			workspace, project == nil, name).Scan(&elsewhere); err != nil {
			return err
		} else if elsewhere {
			return LabelNameError{Elsewhere: true, Project: project != nil}
		}
		var err error
		result, err = q.CreateIssueLabel(ctx, sqlcdb.CreateIssueLabelParams{WorkspaceID: workspace, ProjectID: project, Name: name})
		var conflict *pgconn.PgError
		if errors.As(err, &conflict) && conflict.ConstraintName == "labels_scope_name" {
			return LabelNameError{Project: project != nil}
		}
		if err != nil {
			return err
		}
		return record(ctx, q, actor, meta, workspace, "label.created", "label", result.ID, 1)
	})
	return result, err
}

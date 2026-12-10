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
		if name == "" || strings.ContainsRune(name, 0) || utf8.RuneCountInString(name) > 100 {
			return IssueFieldError{Field: "name", Code: "invalid_name"}
		}
		var err error
		result, err = q.CreateIssueLabel(ctx, sqlcdb.CreateIssueLabelParams{WorkspaceID: workspace, ProjectID: project, Name: name})
		var conflict *pgconn.PgError
		if errors.As(err, &conflict) && conflict.ConstraintName == "labels_scope_name" {
			return ErrLabelNameTaken
		}
		if err != nil {
			return err
		}
		return record(ctx, q, actor, meta, workspace, "label.created", "label", result.ID, 1)
	})
	return result, err
}

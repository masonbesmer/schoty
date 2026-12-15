package tenancy

import (
	"context"
	"errors"

	"schoty/internal/access"
	"schoty/internal/api"
	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
)

var (
	ErrIssueGraphCycle = errors.New("issue graph cycle")
	ErrIssueHierarchy  = errors.New("issue hierarchy requires explicit detachment")
)

const issueChildDetachLimit = 1000

func (m issueMutation) parent(ctx context.Context, project uuid.UUID, id *uuid.UUID) (sqlcdb.Issue, error) {
	if id == nil {
		return sqlcdb.Issue{}, nil
	}
	parent, _, err := getReadableIssue(ctx, m.q, m.actor, m.workspace, *id, m.policy)
	if err != nil {
		return parent, err
	}
	if parent.ProjectID != project {
		return parent, IssueFieldError{Field: "parentId", Code: "parent_project_mismatch"}
	}
	return parent, nil
}

func (m issueMutation) validateParent(ctx context.Context, child sqlcdb.Issue, id *uuid.UUID) error {
	if id == nil {
		return nil
	}
	if _, err := m.parent(ctx, child.ProjectID, id); err != nil {
		return err
	}
	cycle, err := m.q.IssueParentCycle(ctx, sqlcdb.IssueParentCycleParams{
		WorkspaceID: m.workspace, ProjectID: child.ProjectID, IssueID: child.ID, ParentID: *id,
	})
	if err == nil && cycle {
		err = ErrIssueGraphCycle
	}
	return err
}

// detachChildren makes parent's direct children roots when explicit, and otherwise refuses
// while it has any. Trashing the parent (liveOnly) leaves children already in the trash
// alone: they neither block it nor lose their parent link, so restoring the parent and then
// the child brings the hierarchy back (QA A04-5). A move takes every child into account,
// because a link to an issue in another project could not be restored.
func (m issueMutation) detachChildren(ctx context.Context, parent sqlcdb.Issue, explicit, liveOnly bool, meta AuditMeta) error {
	children, err := m.q.ListDirectIssueChildrenForDetach(ctx, sqlcdb.ListDirectIssueChildrenForDetachParams{
		WorkspaceID: m.workspace, ProjectID: parent.ProjectID, ParentID: &parent.ID, LiveOnly: liveOnly,
	})
	if err != nil || len(children) == 0 {
		return err
	}
	if !explicit || len(children) > issueChildDetachLimit {
		return ErrIssueHierarchy
	}
	// Validate all affected issue types before updating any child.
	type statusBinding struct{ issueType, status string }
	checked := make(map[statusBinding]bool)
	for _, child := range children {
		binding := statusBinding{child.TypeKey, child.Status}
		if checked[binding] {
			continue
		}
		if err := m.validateStatus(ctx, sqlcdb.Issue{ProjectID: parent.ProjectID, TypeKey: child.TypeKey, Status: child.Status}, parent.ProjectID); err != nil {
			return err
		}
		checked[binding] = true
	}
	detached, err := m.q.DetachIssueChildren(ctx, sqlcdb.DetachIssueChildrenParams{
		WorkspaceID: m.workspace, ProjectID: parent.ProjectID, ParentID: &parent.ID, LiveOnly: liveOnly,
	})
	if err != nil {
		return err
	}
	for _, child := range detached {
		if err := recordIssueChanges(ctx, m.q, m.actor, meta, m.workspace, "issue.updated", child.ID, child.Version, []api.IssueActivityChange{{Field: "parent"}}); err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) ListIssueChildren(ctx context.Context, actor, workspace, id uuid.UUID, cursor *string, limit int32) (IssuePage, error) {
	after, err := pageStart(cursor, limit)
	if err != nil {
		return IssuePage{}, err
	}
	var page IssuePage
	err = s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		parent, project, err := getReadableIssue(ctx, q, actor, workspace, id, current.policy())
		if err != nil {
			return err
		}
		rows, err := q.ListDirectIssueChildren(ctx, sqlcdb.ListDirectIssueChildrenParams{
			WorkspaceID: workspace, ProjectID: parent.ProjectID, ParentID: &id, AfterID: after, PageSize: limit + 1,
		})
		if err != nil {
			return err
		}
		if len(rows) > int(limit) {
			rows = rows[:limit]
			page.NextCursor = encodeCursor(rows[limit-1].ID)
		}
		m := issueMutation{q: q, workspace: workspace, actor: actor, policy: current.policy()}
		page.Items, err = m.loadIssues(ctx, rows, map[uuid.UUID]string{project.ID: project.Key})
		return err
	})
	return page, err
}

func getReadableIssue(ctx context.Context, q *tenantTx, actor, workspace, id uuid.UUID, policy access.Workspace) (sqlcdb.Issue, Project, error) {
	row, err := q.GetIssue(ctx, sqlcdb.GetIssueParams{WorkspaceID: workspace, ID: id})
	if err != nil {
		return row, Project{}, missingIssue(err)
	}
	if row.DeletedAt != nil {
		return row, Project{}, ErrNotFound
	}
	project, err := getProject(ctx, q, actor, workspace, row.ProjectID, policy)
	return row, project, err
}

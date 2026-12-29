package tenancy

import (
	"context"
	"errors"

	"schoty/internal/api"
	"schoty/internal/db/sqlcdb"
	flow "schoty/internal/workflow"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// ErrBoardColumnMissing: the project's default board has no column for a todo status of the issue's type.
var ErrBoardColumnMissing = errors.New("board: no todo column")

// ListBacklog lists a project's backlog (ADR 0083): live issues whose status is in the
// backlog category, in the backlog rank kept on the project's default board.
func (s *Service) ListBacklog(ctx context.Context, actor, workspace, project uuid.UUID, epic *uuid.UUID, cursor *string, limit int32) (QueryIssuePage, error) {
	var page QueryIssuePage
	err := s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		m := issueMutation{q: q, workspace: workspace, actor: actor, policy: current.policy()}
		if _, err := getProject(ctx, q, actor, workspace, project, m.policy); err != nil {
			return err
		}
		var view uuid.UUID // without a default board the backlog is in id order
		board, err := q.GetDefaultBoard(ctx, sqlcdb.GetDefaultBoardParams{WorkspaceID: workspace, ProjectID: &project})
		if err == nil {
			view = board.ID
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		category := string(api.StatusCategoryBacklog)
		filter := []api.IssueFilter{{Kind: "project", Id: &project}, {Kind: "status-category", Value: &category}}
		if epic != nil {
			filter = append(filter, api.IssueFilter{Kind: "epic", Id: epic})
		}
		page, err = m.queryIssues(ctx, api.IssueQuery{Filter: &api.IssueFilter{Kind: "and", Children: &filter}}, uuid.Nil, 0,
			&boardScope{Backlog: &view}, ClosedHiding{}, cursor, limit)
		return err
	})
	return page, err
}

// backlogIssue locks the project's default board and an issue of its backlog that the
// caller may edit. A replayed request returns its receipt instead.
func (m issueMutation) backlogIssue(ctx context.Context, project uuid.UUID, operation, key string, digest [32]byte, id uuid.UUID, tag *string) (
	board sqlcdb.SavedView, row sqlcdb.Issue, p Project, replay *Issue, err error) {
	if _, err = getProject(ctx, m.q, m.actor, m.workspace, project, m.policy); err != nil {
		return
	}
	board, err = m.q.LockDefaultBoard(ctx, sqlcdb.LockDefaultBoardParams{WorkspaceID: m.workspace, ProjectID: &project})
	if errors.Is(err, pgx.ErrNoRows) {
		err = ErrBoardColumnMissing
	}
	if err != nil {
		return
	}
	receipt, err := m.q.FindIssueMutationReceipt(ctx, sqlcdb.FindIssueMutationReceiptParams{WorkspaceID: m.workspace, ActorID: m.actor, Operation: operation, RequestKey: key})
	if err == nil {
		issue, err := m.replay(ctx, receipt, digest)
		return board, row, p, &issue, err
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return
	}
	if row, p, err = m.issue(ctx, id, tag, false); err != nil {
		return
	}
	found, err := m.backlogGroup(board).members(ctx, func(b *issueQueryBuilder) string { return "i.id=" + b.arg(row.ID, "uuid") })
	if err == nil && len(found) == 0 {
		err = ErrNotFound
	}
	return
}

// ReorderBacklog places a backlog issue between two others of the same backlog.
func (s *Service) ReorderBacklog(ctx context.Context, actor, workspace, project uuid.UUID, meta AuditMeta, tag *string, key string, input api.BoardReorder) (Issue, error) {
	const operation = "backlog.reordered"
	var result Issue
	digest, err := issueRequestDigest(key, struct {
		Project uuid.UUID
		Tag     *string
		Input   api.BoardReorder
	}{project, tag, input})
	if err != nil {
		return result, err
	}
	err = s.inWorkspace(ctx, actor, workspace, true, getWorkspace, func(q *tenantTx, current Workspace) error {
		m := issueMutation{q: q, workspace: workspace, actor: actor, policy: current.policy()}
		board, row, p, replay, err := m.backlogIssue(ctx, project, operation, key, digest, input.IssueId, tag)
		if err != nil || replay != nil {
			if replay != nil {
				result = *replay
			}
			return err
		}
		if err := m.placeCard(ctx, m.backlogGroup(board), row.ID, input.PreviousId, input.NextId); err != nil {
			return err
		}
		if _, err := q.BumpBoardVersion(ctx, sqlcdb.BumpBoardVersionParams{WorkspaceID: workspace, ID: board.ID}); err != nil {
			return err
		}
		if err := record(ctx, q, actor, meta, workspace, "view.board_updated", "view", board.ID, board.Version); err != nil {
			return err
		}
		if err := q.SaveIssueMutationReceipt(ctx, sqlcdb.SaveIssueMutationReceiptParams{WorkspaceID: workspace, ActorID: actor, Operation: operation,
			RequestKey: key, RequestDigest: digest[:], SourceProjectID: p.ID, IssueID: row.ID, Version: row.Version}); err != nil {
			return err
		}
		result, err = m.loadIssue(ctx, row, p.Key)
		return err
	})
	return result, err
}

// MoveBacklogToBoard moves a backlog issue into the default board's first column that maps a
// todo status of its type, after the column's ranked cards, through a transition chosen as a
// board move chooses one.
func (s *Service) MoveBacklogToBoard(ctx context.Context, actor, workspace, project uuid.UUID, meta AuditMeta, tag *string, key string, input api.BacklogMove) (BoardMove, error) {
	const operation = "backlog.moved_to_board"
	var result BoardMove
	digest, err := issueRequestDigest(key, struct {
		Project uuid.UUID
		Tag     *string
		Input   api.BacklogMove
	}{project, tag, input})
	if err != nil {
		return result, err
	}
	err = s.inWorkspace(ctx, actor, workspace, true, getWorkspace, func(q *tenantTx, current Workspace) error {
		m := issueMutation{q: q, workspace: workspace, actor: actor, policy: current.policy()}
		board, row, p, replay, err := m.backlogIssue(ctx, project, operation, key, digest, input.IssueId, tag)
		if replay != nil && err == nil {
			result.Issue, result.BoardVersion = *replay, board.BoardVersion
			result.Column, err = q.GetIssueColumn(ctx, sqlcdb.GetIssueColumnParams{WorkspaceID: workspace, ViewID: board.ID,
				ProjectID: replay.ProjectID, TypeKey: replay.TypeKey, Status: replay.Status})
			if err != nil {
				return missingIssue(err)
			}
			return m.columnFill(ctx, board, &result)
		}
		if err != nil {
			return err
		}
		column, err := m.todoColumn(ctx, board.ID, row, p)
		if err != nil {
			return err
		}
		move := api.BoardMove{IssueId: row.ID, ColumnId: column, TransitionId: input.TransitionId, Fields: input.Fields, AcknowledgedWarnings: input.AcknowledgedWarnings}
		if row, err = m.boardTransition(ctx, board.ID, row, p, move); err != nil {
			return err
		}
		if err := record(ctx, q, actor, meta, workspace, "issue.transitioned", "issue", row.ID, row.Version); err != nil {
			return err
		}
		result.BoardVersion = board.BoardVersion
		ranked, err := m.placeBoardCard(ctx, board, column, row.ID, nil, nil)
		if err != nil {
			return err
		}
		if ranked {
			if result.BoardVersion, err = q.BumpBoardVersion(ctx, sqlcdb.BumpBoardVersionParams{WorkspaceID: workspace, ID: board.ID}); err != nil {
				return err
			}
			if err := record(ctx, q, actor, meta, workspace, "view.board_updated", "view", board.ID, board.Version); err != nil {
				return err
			}
		}
		if err := q.SaveIssueMutationReceipt(ctx, sqlcdb.SaveIssueMutationReceiptParams{WorkspaceID: workspace, ActorID: actor, Operation: operation,
			RequestKey: key, RequestDigest: digest[:], SourceProjectID: p.ID, IssueID: row.ID, Version: row.Version}); err != nil {
			return err
		}
		result.Column = column
		if result.Issue, err = m.loadIssue(ctx, row, p.Key); err != nil {
			return err
		}
		return m.columnFill(ctx, board, &result)
	})
	return result, err
}

// todoColumn is the board's first column that maps a todo status of the issue's type.
func (m issueMutation) todoColumn(ctx context.Context, view uuid.UUID, row sqlcdb.Issue, p Project) (uuid.UUID, error) {
	def, err := m.boundWorkflow(ctx, p.ID, row.TypeKey, true)
	if err != nil {
		return uuid.Nil, err
	}
	columns, err := m.q.ListBoardColumns(ctx, sqlcdb.ListBoardColumnsParams{WorkspaceID: m.workspace, ViewID: view})
	if err != nil {
		return uuid.Nil, err
	}
	for _, column := range columns {
		statuses, err := m.q.ListColumnStatuses(ctx, sqlcdb.ListColumnStatusesParams{WorkspaceID: m.workspace, ViewID: view, ColumnID: column.ID,
			ProjectID: p.ID, TypeKey: row.TypeKey})
		if err != nil {
			return uuid.Nil, err
		}
		for _, mapped := range statuses {
			if status, ok := flow.Status(def, mapped.Status); ok && status.Category == api.StatusCategoryTodo {
				return column.ID, nil
			}
		}
	}
	return uuid.Nil, ErrBoardColumnMissing
}

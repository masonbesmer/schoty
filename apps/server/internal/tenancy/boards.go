package tenancy

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"unicode/utf8"

	"schoty/internal/access"
	"schoty/internal/api"
	"schoty/internal/db/sqlcdb"
	"schoty/internal/rank"
	flow "schoty/internal/workflow"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

const (
	boardColumnLimit  = 50
	boardMappingLimit = 1000
	boardRankLimit    = 1000
	// maxWIPLimit bounds a column's work-in-progress limit (ADR 0209).
	maxWIPLimit = 999
)

var (
	ErrInvalidBoard = errors.New("board: invalid columns")
	ErrBoardStale   = errors.New("board: stale neighbors")
	ErrBoardSorted  = errors.New("board: manual rank disabled")
)

// TransitionChoiceError lists the candidate transitions when a board move
// cannot pick one. Nothing was changed.
type TransitionChoiceError struct{ Transitions []api.AvailableTransition }

func (TransitionChoiceError) Error() string { return "board: transition choice required" }

type BoardMove struct {
	Issue        Issue
	Column       uuid.UUID
	BoardVersion int64
	// WIPLimit is the target column's work-in-progress limit (ADR 0209), nil when it has none; ColumnCount is then how many of
	// its cards the caller sees after the move.
	WIPLimit    *int32
	ColumnCount int64
}

// boardScope restricts an issue query to one column, or to the unmapped group
// when column is nil. With Backlog, the query is a project's backlog instead, in the
// backlog rank of that default board. Its fields are part of the cursor identity.
type boardScope struct {
	Column  *uuid.UUID
	Version int64
	Backlog *uuid.UUID
}

func newBoardScope(column *uuid.UUID, version int64) *boardScope {
	return &boardScope{Column: column, Version: version}
}

// maxClosedDays bounds a board's hideClosedAfterDays (ADR 0112).
const maxClosedDays = 365

// ClosedHiding is a board's display rule for issues in the done or canceled category: those that
// entered their status more than Days days ago (0: none; ADR 0112), and with Released those whose
// milestone is released (ADR 0119).
type ClosedHiding struct {
	Days     int32
	Released bool
}

// closedHiding is the view's hideClosedAfterDays and hideReleased for its board cards.
func closedHiding(row sqlcdb.SavedView) ClosedHiding {
	var hide ClosedHiding
	if d := viewDisplay(row.ID, row.Display); d.Layout == api.ViewDisplayLayoutBoard {
		if d.HideClosedAfterDays != nil {
			hide.Days = *d.HideClosedAfterDays
		}
		hide.Released = d.HideReleased != nil && *d.HideReleased
	}
	return hide
}

// recentlyClosed keeps an issue unless its status is in the done or canceled category and it
// entered that status more than days ago (ADR 0112): the latest status change, or creation for
// an issue that never changed status.
func (b *issueQueryBuilder) recentlyClosed(days int32) string {
	return "NOT (" + b.statusCategoryIn("done", "canceled") + " AND " +
		"COALESCE((SELECT max(s.changed_at) FROM issue_status_changes s WHERE s.workspace_id=i.workspace_id AND s.issue_id=i.id),i.created_at)" +
		"<statement_timestamp()-make_interval(days=>" + b.arg(days, "int") + "))"
}

// unreleasedOrOpen keeps an issue unless its status is in the done or canceled category and its
// milestone is released (ADR 0119).
func (b *issueQueryBuilder) unreleasedOrOpen() string {
	return "NOT (" + b.statusCategoryIn("done", "canceled") + " AND " +
		"EXISTS (SELECT FROM milestones m WHERE m.workspace_id=i.workspace_id AND m.id=i.milestone_id AND m.released_at IS NOT NULL))"
}

func (b *issueQueryBuilder) columnCondition(view uuid.UUID, column *uuid.UUID) string {
	mapped := "SELECT FROM column_status_mappings c WHERE c.workspace_id=i.workspace_id AND c.view_id=" + b.arg(view, "uuid") +
		" AND c.project_id=i.project_id AND c.type_key=i.type_key AND c.status=i.status"
	if column == nil {
		return "NOT EXISTS (" + mapped + ")"
	}
	return "EXISTS (" + mapped + " AND c.column_id=" + b.arg(*column, "uuid") + ")"
}

// rankOrder orders by the rank in a board column, or in the backlog when column is nil.
func (b *issueQueryBuilder) rankOrder(view uuid.UUID, column *uuid.UUID) issueOrdering {
	return issueOrdering{expression: "(SELECT r.rank FROM board_ranks r WHERE r.view_id=" + b.arg(view, "uuid") +
		" AND r.issue_id=i.id AND r.column_id IS NOT DISTINCT FROM " + b.arg(column, "uuid") + `) COLLATE "C"`, cast: "text", direction: "ASC"}
}

// backlogCondition matches a project's backlog: issues whose status is in the backlog category.
func (b *issueQueryBuilder) backlogCondition(project uuid.UUID) string {
	return "i.project_id=" + b.arg(project, "uuid") + " AND " + b.statusCategoryIn("backlog")
}

func viewQuery(row sqlcdb.SavedView) (api.IssueQuery, error) {
	var query api.IssueQuery
	err := json.Unmarshal(row.Query, &query)
	return query, err
}

func manualRank(query api.IssueQuery) bool { return query.Sort == nil }

// boardView returns a readable view, locking it for board writes.
func (m issueMutation) boardView(ctx context.Context, id uuid.UUID, lock bool) (sqlcdb.SavedView, bool, error) {
	if !lock {
		return m.visibleView(ctx, id)
	}
	row, err := m.q.LockView(ctx, sqlcdb.LockViewParams{WorkspaceID: m.workspace, ID: id})
	if err != nil {
		return row, false, missingIssue(err)
	}
	read, edit, err := access.ViewPermissions(ctx, m.q.Queries, m.actor, m.policy, row)
	if err == nil && (!read || row.DeletedAt != nil) {
		err = ErrNotFound
	}
	return row, edit, err
}

// boardIssueIDs returns, in ID order, live issues that the caller can read,
// that match the view filter, and that satisfy extra.
func (m issueMutation) boardIssueIDs(ctx context.Context, view sqlcdb.SavedView, extra func(*issueQueryBuilder) string) ([]uuid.UUID, error) {
	query, err := viewQuery(view)
	if err != nil {
		return nil, err
	}
	return m.liveIssueIDs(ctx, func(b *issueQueryBuilder) (string, error) {
		filter, err := b.filter(ctx, query.Filter, 0)
		return "(" + filter + ") AND (" + extra(b) + ")", err
	})
}

// liveIssueIDs returns, in ID order, live issues that the caller can read and that satisfy where.
func (m issueMutation) liveIssueIDs(ctx context.Context, where func(*issueQueryBuilder) (string, error)) ([]uuid.UUID, error) {
	b, err := m.queryBuilder(ctx, true)
	if err != nil {
		return nil, err
	}
	condition, err := where(b)
	if err != nil {
		return nil, err
	}
	rows, err := m.q.tx.Query(ctx, "SELECT i.id FROM issues i WHERE i.workspace_id=$1 AND i.project_id=ANY($2::uuid[]) AND "+
		"i.deleted_at IS NULL AND ("+condition+") ORDER BY i.id LIMIT "+b.arg(boardRankLimit+1, "int"), b.args...)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
}

// rankGroup is where a card is ranked: a board column, or the backlog of a default board's
// project (column nil). members returns, in ID order, the caller's readable issues of the
// group that satisfy extra.
type rankGroup struct {
	view    uuid.UUID
	column  *uuid.UUID
	members func(ctx context.Context, extra func(*issueQueryBuilder) string) ([]uuid.UUID, error)
}

func (m issueMutation) columnGroup(board sqlcdb.SavedView, column uuid.UUID) rankGroup {
	return rankGroup{view: board.ID, column: &column, members: func(ctx context.Context, extra func(*issueQueryBuilder) string) ([]uuid.UUID, error) {
		return m.boardIssueIDs(ctx, board, func(b *issueQueryBuilder) string { return b.columnCondition(board.ID, &column) + " AND " + extra(b) })
	}}
}

func (m issueMutation) backlogGroup(board sqlcdb.SavedView) rankGroup {
	return rankGroup{view: board.ID, members: func(ctx context.Context, extra func(*issueQueryBuilder) string) ([]uuid.UUID, error) {
		return m.liveIssueIDs(ctx, func(b *issueQueryBuilder) (string, error) {
			return b.backlogCondition(*board.ProjectID) + " AND " + extra(b), nil
		})
	}}
}

func (m issueMutation) boardColumns(ctx context.Context, row sqlcdb.SavedView, edit bool) (api.BoardColumns, error) {
	value := api.BoardColumns{ViewVersion: row.Version, BoardVersion: row.BoardVersion, CanEdit: edit, Columns: []api.BoardColumn{}}
	query, err := viewQuery(row)
	if err != nil {
		return value, err
	}
	value.ManualRank = manualRank(query)
	readable, _, err := issueProjects(ctx, m.q, m.actor, m.workspace, m.policy, nil, false)
	if err != nil {
		return value, err
	}
	columns, err := m.q.ListBoardColumns(ctx, sqlcdb.ListBoardColumnsParams{WorkspaceID: m.workspace, ViewID: row.ID})
	if err != nil {
		return value, err
	}
	mappings, err := m.q.ListViewMappings(ctx, sqlcdb.ListViewMappingsParams{WorkspaceID: m.workspace, ViewID: row.ID})
	if err != nil {
		return value, err
	}
	for _, column := range columns {
		item := api.BoardColumn{Id: column.ID, Name: column.Name, Mappings: []api.BoardColumnMapping{}, WipLimit: column.WipLimit}
		for _, mapping := range mappings {
			if mapping.ColumnID == column.ID && slices.Contains(readable, mapping.ProjectID) {
				item.Mappings = append(item.Mappings, api.BoardColumnMapping{ProjectId: mapping.ProjectID, Type: mapping.TypeKey,
					Status: mapping.Status, Default: mapping.IsDefault})
			}
		}
		value.Columns = append(value.Columns, item)
	}
	unmapped, err := m.queryIssues(ctx, query, row.ID, row.Version, newBoardScope(nil, row.BoardVersion), closedHiding(row), nil, 1)
	value.UnmappedCount = unmapped.Total
	return value, err
}

func (s *Service) GetBoardColumns(ctx context.Context, actor, workspace, view uuid.UUID) (api.BoardColumns, error) {
	var value api.BoardColumns
	err := s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		m := issueMutation{q: q, workspace: workspace, actor: actor, policy: current.policy()}
		row, edit, err := m.boardView(ctx, view, false)
		if err != nil {
			return err
		}
		value, err = m.boardColumns(ctx, row, edit)
		return err
	})
	return value, err
}

func (s *Service) ListBoardCards(ctx context.Context, actor, workspace, view uuid.UUID, column *uuid.UUID, cursor *string, limit int32) (QueryIssuePage, int64, error) {
	var page QueryIssuePage
	var version int64
	err := s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		m := issueMutation{q: q, workspace: workspace, actor: actor, policy: current.policy()}
		row, _, err := m.boardView(ctx, view, false)
		if err != nil {
			return err
		}
		if column != nil {
			if _, err := q.GetBoardColumn(ctx, sqlcdb.GetBoardColumnParams{WorkspaceID: workspace, ViewID: view, ID: *column}); err != nil {
				return missingIssue(err)
			}
		}
		query, err := viewQuery(row)
		if err != nil {
			return err
		}
		version = row.BoardVersion
		page, err = m.queryIssues(ctx, query, view, row.Version, newBoardScope(column, row.BoardVersion), closedHiding(row), cursor, limit)
		return err
	})
	return page, version, err
}

type boardMappingKey struct {
	project      uuid.UUID
	typeKey      string
	status       string
	defaultGroup uuid.UUID
}

func (s *Service) ReplaceBoardColumns(ctx context.Context, actor, workspace, view uuid.UUID, meta AuditMeta, tag *string, input api.BoardColumnsInput) (api.BoardColumns, error) {
	var value api.BoardColumns
	err := s.inWorkspace(ctx, actor, workspace, true, getWorkspace, func(q *tenantTx, current Workspace) error {
		m := issueMutation{q: q, workspace: workspace, actor: actor, policy: current.policy()}
		row, edit, err := m.boardView(ctx, view, true)
		if err != nil {
			return err
		}
		if !edit {
			return ErrForbidden
		}
		if err := collabVersion(tag, row.Version); err != nil {
			return err
		}
		readable, _, err := issueProjects(ctx, q, actor, workspace, m.policy, nil, false)
		if err != nil {
			return err
		}
		existing, err := q.ListBoardColumns(ctx, sqlcdb.ListBoardColumnsParams{WorkspaceID: workspace, ViewID: view})
		if err != nil {
			return err
		}
		mappings, err := q.ListViewMappings(ctx, sqlcdb.ListViewMappingsParams{WorkspaceID: workspace, ViewID: view})
		if err != nil {
			return err
		}
		if len(input.Columns) > boardColumnLimit {
			return ErrInvalidBoard
		}
		names := make([]string, len(existing))
		for i, column := range existing {
			names[i] = column.Name
		}
		keep := make([]uuid.UUID, 0, len(input.Columns))
		seen := map[boardMappingKey]bool{}
		defaults := map[boardMappingKey]bool{}
		workflows := map[boardMappingKey]api.WorkflowDefinition{}
		total := 0
		for i := range input.Columns {
			column := &input.Columns[i]
			column.Name = strings.TrimSpace(column.Name)
			if column.Name == "" || strings.ContainsRune(column.Name, 0) || utf8.RuneCountInString(column.Name) > 100 {
				return ErrInvalidBoard
			}
			if err := lineTexts("columns", []string{column.Name}, names); err != nil {
				return err
			}
			if limit, err := column.WipLimit.Get(); err == nil && (limit < 1 || limit > maxWIPLimit) {
				return ErrInvalidBoard
			}
			if column.Id == nil {
				id, err := uuid.NewV7()
				if err != nil {
					return err
				}
				column.Id = &id
			} else if !slices.ContainsFunc(existing, func(c sqlcdb.BoardColumn) bool { return c.ID == *column.Id }) || slices.Contains(keep, *column.Id) {
				return ErrInvalidBoard
			}
			keep = append(keep, *column.Id)
			total += len(column.Mappings)
			if total > boardMappingLimit {
				return ErrInvalidBoard
			}
			for _, mapping := range column.Mappings {
				if !slices.Contains(readable, mapping.ProjectId) {
					return ErrInvalidBoard
				}
				binding := boardMappingKey{project: mapping.ProjectId, typeKey: mapping.Type}
				def, ok := workflows[binding]
				if !ok {
					def, err = m.boundWorkflow(ctx, mapping.ProjectId, mapping.Type, false)
					if errors.Is(err, ErrIssueWorkflow) {
						return ErrInvalidBoard
					} else if err != nil {
						return err
					}
					workflows[binding] = def
				}
				if _, ok := flow.Status(def, mapping.Status); !ok {
					return ErrInvalidBoard
				}
				key := boardMappingKey{project: mapping.ProjectId, typeKey: mapping.Type, status: mapping.Status}
				group := boardMappingKey{project: mapping.ProjectId, typeKey: mapping.Type, defaultGroup: *column.Id}
				if seen[key] || mapping.Default && defaults[group] {
					return ErrInvalidBoard
				}
				seen[key] = true
				defaults[group] = defaults[group] || mapping.Default
			}
		}
		for _, mapping := range mappings {
			if !slices.Contains(readable, mapping.ProjectID) && !slices.Contains(keep, mapping.ColumnID) {
				return ErrForbidden
			}
		}
		if err := q.DeleteBoardColumns(ctx, sqlcdb.DeleteBoardColumnsParams{WorkspaceID: workspace, ViewID: view, Keep: keep}); err != nil {
			return err
		}
		if err := q.DeleteViewMappings(ctx, sqlcdb.DeleteViewMappingsParams{WorkspaceID: workspace, ViewID: view, ProjectIds: readable}); err != nil {
			return err
		}
		for position, column := range input.Columns {
			var limit *int32
			if value, err := column.WipLimit.Get(); err == nil {
				limit = &value
			}
			if err := q.SaveBoardColumn(ctx, sqlcdb.SaveBoardColumnParams{WorkspaceID: workspace, ViewID: view, ID: *column.Id,
				Name: column.Name, Position: int32(position), WipLimit: limit}); err != nil {
				return err
			}
			for _, mapping := range column.Mappings {
				if err := q.InsertColumnMapping(ctx, sqlcdb.InsertColumnMappingParams{WorkspaceID: workspace, ViewID: view, ColumnID: *column.Id,
					ProjectID: mapping.ProjectId, TypeKey: mapping.Type, Status: mapping.Status, IsDefault: mapping.Default}); err != nil {
					return err
				}
			}
		}
		row, err = q.BumpViewVersion(ctx, sqlcdb.BumpViewVersionParams{WorkspaceID: workspace, ID: view})
		if err != nil {
			return err
		}
		if err := record(ctx, q, actor, meta, workspace, "view.updated", "view", view, row.Version); err != nil {
			return err
		}
		value, err = m.boardColumns(ctx, row, true)
		return err
	})
	return value, err
}

// MoveBoardCard ranks a card in a column and, when the target column does not
// map the issue's status, applies one workflow transition in the same
// transaction. A reorder keeps the card in its current column.
func (s *Service) MoveBoardCard(ctx context.Context, actor, workspace, view uuid.UUID, meta AuditMeta, tag *string, key string, input api.BoardMove, reorder bool) (BoardMove, error) {
	var result BoardMove
	operation := "board.card_moved"
	if reorder {
		operation = "board.card_reordered"
	}
	digest, err := issueRequestDigest(key, struct {
		View  uuid.UUID
		Tag   *string
		Input api.BoardMove
	}{view, tag, input})
	if err != nil {
		return result, err
	}
	err = s.inWorkspace(ctx, actor, workspace, true, getWorkspace, func(q *tenantTx, current Workspace) error {
		m := issueMutation{q: q, workspace: workspace, actor: actor, policy: current.policy()}
		board, _, err := m.boardView(ctx, view, true)
		if err != nil {
			return err
		}
		receipt, err := q.FindIssueMutationReceipt(ctx, sqlcdb.FindIssueMutationReceiptParams{WorkspaceID: workspace, ActorID: actor, Operation: operation, RequestKey: key})
		if err == nil {
			if result.Issue, err = m.replay(ctx, receipt, digest); err != nil {
				return err
			}
			result.BoardVersion = board.BoardVersion
			result.Column, err = q.GetIssueColumn(ctx, sqlcdb.GetIssueColumnParams{WorkspaceID: workspace, ViewID: view,
				ProjectID: result.Issue.ProjectID, TypeKey: result.Issue.TypeKey, Status: result.Issue.Status})
			if err != nil {
				return missingIssue(err)
			}
			return m.columnFill(ctx, board, &result)
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		row, p, err := m.issue(ctx, input.IssueId, tag, false)
		if err != nil {
			return err
		}
		onBoard, err := m.boardIssueIDs(ctx, board, func(b *issueQueryBuilder) string { return "i.id=" + b.arg(row.ID, "uuid") })
		if err != nil {
			return err
		}
		if len(onBoard) == 0 {
			return ErrNotFound
		}
		column, err := q.GetIssueColumn(ctx, sqlcdb.GetIssueColumnParams{WorkspaceID: workspace, ViewID: view, ProjectID: row.ProjectID, TypeKey: row.TypeKey, Status: row.Status})
		mapped := err == nil
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if reorder {
			if !mapped {
				return ErrInvalidBoard
			}
			input.ColumnId = column
		} else if _, err := q.GetBoardColumn(ctx, sqlcdb.GetBoardColumnParams{WorkspaceID: workspace, ViewID: view, ID: input.ColumnId}); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return ErrInvalidBoard
			}
			return err
		}
		if !mapped || column != input.ColumnId {
			if row, err = m.boardTransition(ctx, view, row, p, input); err != nil {
				return err
			}
			if err := record(ctx, q, actor, meta, workspace, "issue.transitioned", "issue", row.ID, row.Version); err != nil {
				return err
			}
		}
		result.BoardVersion = board.BoardVersion
		ranked, err := m.placeBoardCard(ctx, board, input.ColumnId, row.ID, input.PreviousId, input.NextId)
		if err != nil {
			return err
		}
		if ranked {
			if result.BoardVersion, err = q.BumpBoardVersion(ctx, sqlcdb.BumpBoardVersionParams{WorkspaceID: workspace, ID: view}); err != nil {
				return err
			}
			if err := record(ctx, q, actor, meta, workspace, "view.board_updated", "view", view, board.Version); err != nil {
				return err
			}
		}
		if err := q.SaveIssueMutationReceipt(ctx, sqlcdb.SaveIssueMutationReceiptParams{WorkspaceID: workspace, ActorID: actor, Operation: operation,
			RequestKey: key, RequestDigest: digest[:], SourceProjectID: p.ID, IssueID: row.ID, Version: row.Version}); err != nil {
			return err
		}
		result.Column = input.ColumnId
		if result.Issue, err = m.loadIssue(ctx, row, p.Key); err != nil {
			return err
		}
		return m.columnFill(ctx, board, &result)
	})
	return result, err
}

// columnFill adds the target column's work-in-progress limit to a move's answer and, when it has one, how many of the
// column's cards the caller sees now, as the board's column head counts them (ADR 0209). The limit is advisory: the move
// stands either way.
func (m issueMutation) columnFill(ctx context.Context, board sqlcdb.SavedView, result *BoardMove) error {
	column, err := m.q.GetBoardColumn(ctx, sqlcdb.GetBoardColumnParams{WorkspaceID: m.workspace, ViewID: board.ID, ID: result.Column})
	if err != nil || column.WipLimit == nil {
		return missingIssue(err)
	}
	query, err := viewQuery(board)
	if err != nil {
		return err
	}
	page, err := m.queryIssues(ctx, query, board.ID, board.Version, newBoardScope(&result.Column, result.BoardVersion), closedHiding(board), nil, 1)
	result.WIPLimit, result.ColumnCount = column.WipLimit, page.Total
	return err
}

// boardTransition chooses the transition into the target column: the requested
// candidate, else the single candidate reaching the column default, else the
// only candidate. Several candidates require an explicit choice. With no candidate,
// a workflow with open transitions moves the issue directly to the column's default
// status, else its first status in workflow order, among those no defined transition
// from the current status leads to (ADR 0093).
func (m issueMutation) boardTransition(ctx context.Context, view uuid.UUID, row sqlcdb.Issue, p Project, input api.BoardMove) (sqlcdb.Issue, error) {
	targets, err := m.q.ListColumnStatuses(ctx, sqlcdb.ListColumnStatusesParams{WorkspaceID: m.workspace, ViewID: view, ColumnID: input.ColumnId,
		ProjectID: row.ProjectID, TypeKey: row.TypeKey})
	if err != nil {
		return row, err
	}
	def, open, err := m.boundFlow(ctx, p.ID, row.TypeKey, true)
	if err != nil {
		return row, err
	}
	state, err := m.transitionState(ctx, row, p, def)
	if err != nil {
		return row, err
	}
	// Transitions into the column whose conditions fail are not candidates, but the refusal
	// names their rules (Problem.failedRules) so the board can say why.
	var candidates []api.WorkflowTransition
	blocked := map[uuid.UUID]TransitionRuleError{}
	failed := TransitionRuleError{err: ErrTransitionUnavailable}
	for _, edge := range def.Transitions {
		if edge.From != row.Status || !slices.ContainsFunc(targets, func(t sqlcdb.ListColumnStatusesRow) bool { return t.Status == edge.To }) {
			continue
		}
		ok, kinds := flow.Explain(edge.Condition, state.leaf)
		if ok {
			candidates = append(candidates, edge)
			continue
		}
		unmet := state.unmet(edge.Condition)
		blocked[edge.Id] = TransitionRuleError{err: ErrTransitionUnavailable, Rules: kinds, Unmet: unmet}
		for _, kind := range kinds {
			if !slices.Contains(failed.Rules, kind) {
				failed.Rules = append(failed.Rules, kind)
			}
		}
		failed.Unmet = append(failed.Unmet, unmet...)
	}
	unavailable := func(rules TransitionRuleError) error {
		if len(rules.Rules) == 0 {
			return ErrTransitionUnavailable
		}
		return rules
	}
	chosen := -1
	switch {
	case len(candidates) == 0 && input.TransitionId == nil && input.Fields == nil:
		direct := directStatuses(def, open, row.Status)
		target := ""
		for _, status := range def.Statuses {
			if !slices.Contains(direct, status.Id) {
				continue
			}
			i := slices.IndexFunc(targets, func(t sqlcdb.ListColumnStatusesRow) bool { return t.Status == status.Id })
			if i < 0 {
				continue
			}
			if target == "" || targets[i].IsDefault {
				target = status.Id
			}
			if targets[i].IsDefault {
				break
			}
		}
		if target == "" {
			return row, unavailable(failed)
		}
		return m.moveDirectly(ctx, row, p, target)
	case input.TransitionId != nil:
		chosen = slices.IndexFunc(candidates, func(edge api.WorkflowTransition) bool { return edge.Id == *input.TransitionId })
		if chosen < 0 {
			return row, unavailable(blocked[*input.TransitionId])
		}
	case len(candidates) == 0:
		return row, unavailable(failed)
	case len(candidates) == 1:
		chosen = 0
	default:
		var defaults []int
		for i, edge := range candidates {
			if slices.ContainsFunc(targets, func(t sqlcdb.ListColumnStatusesRow) bool { return t.IsDefault && t.Status == edge.To }) {
				defaults = append(defaults, i)
			}
		}
		if len(defaults) != 1 {
			choice := TransitionChoiceError{Transitions: make([]api.AvailableTransition, 0, len(candidates))}
			for _, edge := range candidates {
				choice.Transitions = append(choice.Transitions, api.AvailableTransition{Id: edge.Id, Name: edge.Name, To: edge.To})
			}
			return row, choice
		}
		chosen = defaults[0]
	}
	return m.applyTransition(ctx, row, p, candidates[chosen], state, input.Fields, input.AcknowledgedWarnings)
}

// placeBoardCard ranks the card in a board column unless the view is sorted. It
// reports whether a rank changed.
func (m issueMutation) placeBoardCard(ctx context.Context, board sqlcdb.SavedView, column, issue uuid.UUID, previous, next *uuid.UUID) (bool, error) {
	query, err := viewQuery(board)
	if err != nil {
		return false, err
	}
	if !manualRank(query) {
		if previous != nil || next != nil {
			return false, ErrBoardSorted
		}
		return false, nil
	}
	return true, m.placeCard(ctx, m.columnGroup(board, column), issue, previous, next)
}

// placeCard writes the card's rank in its group. Keys are computed against
// the real neighbors, including cards hidden from the caller, under the view
// row lock.
func (m issueMutation) placeCard(ctx context.Context, g rankGroup, issue uuid.UUID, previous, next *uuid.UUID) error {
	var anchors []uuid.UUID
	for _, anchor := range []*uuid.UUID{previous, next} {
		if anchor != nil {
			if *anchor == issue || slices.Contains(anchors, *anchor) {
				return ErrBoardStale
			}
			anchors = append(anchors, *anchor)
		}
	}
	ranks := map[uuid.UUID]string{}
	if len(anchors) > 0 {
		visible, err := g.members(ctx, func(b *issueQueryBuilder) string { return "i.id=ANY(" + b.arg(anchors, "uuid[]") + ")" })
		if err != nil {
			return err
		}
		if len(visible) != len(anchors) {
			return ErrBoardStale
		}
		if ranks, err = m.columnRanks(ctx, g, anchors); err != nil {
			return err
		}
		var unranked *uuid.UUID
		for _, anchor := range anchors {
			if _, ok := ranks[anchor]; !ok && (unranked == nil || bytes.Compare(anchor[:], unranked[:]) > 0) {
				unranked = &anchor
			}
		}
		if unranked != nil {
			if err := m.rankPrefix(ctx, g, issue, *unranked); err != nil {
				return err
			}
			if ranks, err = m.columnRanks(ctx, g, anchors); err != nil {
				return err
			}
		}
	}
	neighbor := func(found string, err error) (string, error) {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", nil
		}
		return found, err
	}
	var lower, upper string
	var err error
	switch {
	case previous != nil:
		lower = ranks[*previous]
		if next != nil && ranks[*next] <= lower {
			return ErrBoardStale
		}
		upper, err = neighbor(m.q.NextColumnRank(ctx, sqlcdb.NextColumnRankParams{WorkspaceID: m.workspace, ViewID: g.view, ColumnID: g.column, IssueID: issue, After: lower}))
	case next != nil:
		upper = ranks[*next]
		lower, err = neighbor(m.q.PreviousColumnRank(ctx, sqlcdb.PreviousColumnRankParams{WorkspaceID: m.workspace, ViewID: g.view, ColumnID: g.column, IssueID: issue, Before: upper}))
	default:
		lower, err = neighbor(m.q.LastColumnRank(ctx, sqlcdb.LastColumnRankParams{WorkspaceID: m.workspace, ViewID: g.view, ColumnID: g.column, IssueID: issue}))
	}
	if err != nil {
		return err
	}
	key, err := rank.Between(lower, upper)
	if err != nil {
		return err
	}
	return m.q.SetBoardRank(ctx, sqlcdb.SetBoardRankParams{WorkspaceID: m.workspace, ViewID: g.view, IssueID: issue, ColumnID: g.column, Rank: key})
}

func (m issueMutation) columnRanks(ctx context.Context, g rankGroup, issues []uuid.UUID) (map[uuid.UUID]string, error) {
	rows, err := m.q.GetColumnRanks(ctx, sqlcdb.GetColumnRanksParams{WorkspaceID: m.workspace, ViewID: g.view, ColumnID: g.column, IssueIds: issues})
	ranks := make(map[uuid.UUID]string, len(rows))
	for _, row := range rows {
		ranks[row.IssueID] = row.Rank
	}
	return ranks, err
}

// rankPrefix appends ranks for the caller's visible unranked cards in the
// group up to anchor, in ID order. Unranked cards already display after the
// ranked ones in ID order, so the visible order does not change.
func (m issueMutation) rankPrefix(ctx context.Context, g rankGroup, moving, anchor uuid.UUID) error {
	ids, err := g.members(ctx, func(b *issueQueryBuilder) string {
		return "i.id<=" + b.arg(anchor, "uuid") + " AND i.id<>" + b.arg(moving, "uuid") +
			" AND NOT EXISTS (SELECT FROM board_ranks r WHERE r.view_id=" + b.arg(g.view, "uuid") +
			" AND r.issue_id=i.id AND r.column_id IS NOT DISTINCT FROM " + b.arg(g.column, "uuid") + ")"
	})
	if err != nil {
		return err
	}
	if len(ids) > boardRankLimit {
		return ErrConfigLimit
	}
	last, err := m.q.LastColumnRank(ctx, sqlcdb.LastColumnRankParams{WorkspaceID: m.workspace, ViewID: g.view, ColumnID: g.column, IssueID: uuid.Nil})
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	for _, id := range ids {
		if last, err = rank.Between(last, ""); err != nil {
			return err
		}
		if err := m.q.SetBoardRank(ctx, sqlcdb.SetBoardRankParams{WorkspaceID: m.workspace, ViewID: g.view, IssueID: id, ColumnID: g.column, Rank: last}); err != nil {
			return err
		}
	}
	return nil
}

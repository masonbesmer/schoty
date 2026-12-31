package tenancy

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"regexp"
	"slices"
	"strconv"

	"schoty/internal/access"
	"schoty/internal/api"
	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type Issue struct {
	sqlcdb.Issue
	Key          string
	AssigneeIDs  []uuid.UUID
	LabelIDs     []uuid.UUID
	CustomFields []api.IssueFieldValue
	// Blocked: an open, live issue the reader can see blocks this one (ADR 0074).
	Blocked bool
	// ChildCounts: only when the query asked for them (ADR 0083).
	ChildCounts *api.IssueChildCounts
}

type IssuePage struct {
	Items      []Issue
	NextCursor *string
	Total      *int64 // in all pages; only for the trash (ADR 0210)
}

var issueKeyPattern = regexp.MustCompile(`^([A-Z][A-Z0-9]{1,9})-([1-9][0-9]{0,18})$`)

func (s *Service) GetIssue(ctx context.Context, actor, workspace, id uuid.UUID) (Issue, error) {
	return s.readIssue(ctx, actor, workspace, id, "", 0)
}

func (s *Service) GetIssueByKey(ctx context.Context, actor, workspace uuid.UUID, key string) (Issue, error) {
	parts := issueKeyPattern.FindStringSubmatch(key)
	if parts == nil {
		return Issue{}, ErrNotFound
	}
	number, err := strconv.ParseInt(parts[2], 10, 64)
	if err != nil {
		return Issue{}, ErrNotFound
	}
	return s.readIssue(ctx, actor, workspace, uuid.Nil, parts[1], number)
}

func (s *Service) readIssue(ctx context.Context, actor, workspace, id uuid.UUID, prefix string, number int64) (Issue, error) {
	var result Issue
	err := s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		if prefix != "" {
			resolved, err := q.ResolveIssueAlias(ctx, sqlcdb.ResolveIssueAliasParams{WorkspaceID: workspace, Prefix: prefix, Number: number})
			if err != nil {
				return missingIssue(err)
			}
			id = resolved
		}
		row, project, err := getReadableIssue(ctx, q, actor, workspace, id, current.policy())
		if err != nil {
			return err
		}
		m := issueMutation{q: q, workspace: workspace, actor: actor, policy: current.policy()}
		result, err = m.loadIssue(ctx, row, project.Key)
		return err
	})
	return result, err
}

func (s *Service) ListIssues(ctx context.Context, actor, workspace uuid.UUID, project *uuid.UUID, trashed bool, cursor *string, limit int32, filter IssueFieldFilter) (IssuePage, error) {
	after, err := pageStart(cursor, limit)
	if err != nil {
		return IssuePage{}, err
	}
	page := IssuePage{Items: []Issue{}}
	err = s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		ids, prefixes, err := issueProjects(ctx, q, actor, workspace, current.policy(), project, trashed)
		if err != nil || len(ids) == 0 {
			return err
		}
		params := sqlcdb.ListIssuesParams{WorkspaceID: workspace, ProjectIds: ids, Trashed: trashed, AfterID: after, PageSize: limit + 1}
		if err := prepareIssueFieldFilter(ctx, q, workspace, project, filter, &params); err != nil {
			return err
		}
		rows, err := q.ListIssues(ctx, params)
		if err != nil {
			return err
		}
		if len(rows) > int(limit) {
			rows = rows[:limit]
			page.NextCursor = encodeCursor(rows[limit-1].ID)
		}
		// The trash says how many it holds, by the same filters and access (ADR 0210); a project's trash is small.
		if trashed {
			total, err := q.CountTrashedIssues(ctx, sqlcdb.CountTrashedIssuesParams{WorkspaceID: workspace, ProjectIds: ids,
				FilterField: params.FilterField, FilterOperator: params.FilterOperator, FilterValue: params.FilterValue})
			if err != nil {
				return err
			}
			page.Total = &total
		}
		m := issueMutation{q: q, workspace: workspace, actor: actor, policy: current.policy()}
		page.Items, err = m.loadIssues(ctx, rows, prefixes)
		return err
	})
	return page, err
}

func issueProjects(ctx context.Context, q *tenantTx, actor, workspace uuid.UUID, policy access.Workspace, project *uuid.UUID, trashed bool) ([]uuid.UUID, map[uuid.UUID]string, error) {
	if !q.sharedLock {
		return loadIssueProjects(ctx, q, actor, workspace, policy, project, trashed)
	}
	// A request asks this once per saved view, filter or issue it checks (a view list asked it
	// dozens of times); under the shared workspace lock the answer cannot change.
	key := projectAccessKey{actor: actor, workspace: workspace, policy: policy, trashed: trashed}
	if project != nil {
		key.project = *project
	}
	cached, ok := q.projects[key]
	if !ok {
		ids, prefixes, err := loadIssueProjects(ctx, q, actor, workspace, policy, project, trashed)
		if err != nil {
			return nil, nil, err
		}
		if q.projects == nil {
			q.projects = map[projectAccessKey]projectAccess{}
		}
		cached = projectAccess{ids: ids, prefixes: prefixes}
		q.projects[key] = cached
	}
	// Copies: callers may extend what they are given.
	return slices.Clone(cached.ids), maps.Clone(cached.prefixes), nil
}

func loadIssueProjects(ctx context.Context, q *tenantTx, actor, workspace uuid.UUID, policy access.Workspace, project *uuid.UUID, trashed bool) ([]uuid.UUID, map[uuid.UUID]string, error) {
	prefixes := map[uuid.UUID]string{}
	var ids []uuid.UUID
	const batch = 100
	params := sqlcdb.ListProjectAccessParams{ActorID: actor, WorkspaceID: workspace, ProjectID: project, IncludeArchived: true, PageSize: batch}
	for {
		rows, err := q.ListProjectAccess(ctx, params)
		if err != nil {
			return nil, nil, err
		}
		for _, row := range rows {
			p := access.ProjectFromRow(row, policy)
			if p.CanRead() && (!trashed || p.CanMutateIssues()) {
				ids = append(ids, row.Project.ID)
				prefixes[row.Project.ID] = row.Project.Key
			}
		}
		if len(rows) < batch {
			break
		}
		params.AfterID = rows[len(rows)-1].Project.ID
	}
	if project != nil && len(ids) == 0 {
		return nil, nil, ErrNotFound
	}
	return ids, prefixes, nil
}

func (m issueMutation) loadIssue(ctx context.Context, row sqlcdb.Issue, prefix string) (Issue, error) {
	items, err := m.loadIssues(ctx, []sqlcdb.Issue{row}, map[uuid.UUID]string{row.ProjectID: prefix})
	if err != nil {
		return Issue{}, err
	}
	return items[0], nil
}

func (m issueMutation) loadIssues(ctx context.Context, rows []sqlcdb.Issue, prefixes map[uuid.UUID]string) ([]Issue, error) {
	q, workspace := m.q, m.workspace
	items := make([]Issue, len(rows))
	if len(rows) == 0 {
		return items, nil
	}
	ids := make([]uuid.UUID, len(rows))
	index := make(map[uuid.UUID]int, len(rows))
	for i, row := range rows {
		ids[i], index[row.ID] = row.ID, i
		doc, err := m.readDocument(ctx, row, row.Description)
		if err != nil {
			return nil, err
		}
		row.Description, err = json.Marshal(doc)
		if err != nil {
			return nil, err
		}
		items[i] = Issue{Issue: row, Key: prefixes[row.ProjectID] + "-" + strconv.FormatInt(row.Number, 10),
			AssigneeIDs: []uuid.UUID{}, LabelIDs: []uuid.UUID{}, CustomFields: []api.IssueFieldValue{}}
	}
	assignees, err := q.ListIssueAssignments(ctx, sqlcdb.ListIssueAssignmentsParams{WorkspaceID: workspace, IssueIds: ids})
	if err != nil {
		return nil, err
	}
	for _, row := range assignees {
		i := index[row.IssueID]
		items[i].AssigneeIDs = append(items[i].AssigneeIDs, row.UserID)
	}
	labels, err := q.ListIssueLabelIDs(ctx, sqlcdb.ListIssueLabelIDsParams{WorkspaceID: workspace, IssueIds: ids})
	if err != nil {
		return nil, err
	}
	for _, row := range labels {
		i := index[row.IssueID]
		items[i].LabelIDs = append(items[i].LabelIDs, row.LabelID)
	}
	values, err := q.ListVisibleIssueFieldValues(ctx, sqlcdb.ListVisibleIssueFieldValuesParams{WorkspaceID: workspace, IssueIds: ids})
	if err != nil {
		return nil, err
	}
	for _, row := range values {
		if row.Value == nil {
			continue
		}
		var value api.FieldValue
		if err := json.Unmarshal(row.Value, &value); err != nil {
			return nil, err
		}
		i := index[row.IssueID]
		items[i].CustomFields = append(items[i].CustomFields, api.IssueFieldValue{FieldId: row.FieldID, Value: &value})
	}
	return items, m.markBlocked(ctx, items, index)
}

// markBlocked sets Blocked from the open blockers in projects the reader can read, so a card
// never reveals an issue it could not open (ADR 0074).
func (m issueMutation) markBlocked(ctx context.Context, items []Issue, index map[uuid.UUID]int) error {
	ids := make([]uuid.UUID, len(items))
	for i, item := range items {
		ids[i] = item.ID
	}
	blockers, err := m.q.ListOpenIssueBlockers(ctx, sqlcdb.ListOpenIssueBlockersParams{WorkspaceID: m.workspace, IssueIds: ids})
	if err != nil {
		return err
	}
	readable := map[uuid.UUID]bool{}
	for _, row := range blockers {
		ok, seen := readable[row.ProjectID]
		if !seen {
			_, _, err := issueProjects(ctx, m.q, m.actor, m.workspace, m.policy, &row.ProjectID, false)
			if err != nil && !errors.Is(err, ErrNotFound) {
				return err
			}
			ok = err == nil
			readable[row.ProjectID] = ok
		}
		if ok {
			items[index[row.IssueID]].Blocked = true
		}
	}
	return nil
}

func missingIssue(err error) error {
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNotFound
	}
	return err
}

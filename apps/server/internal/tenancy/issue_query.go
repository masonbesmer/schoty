package tenancy

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"schoty/internal/access"
	"schoty/internal/api"
	"schoty/internal/customfield"
	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

var (
	ErrInvalidFilter = errors.New("invalid issue filter")
	ErrInvalidSort   = errors.New("invalid issue sort")
	// ErrInvalidHideClosed is a hideClosedAfterDays outside 1–365 (ADR 0112, A06-2).
	ErrInvalidHideClosed = errors.New("invalid hideClosedAfterDays")
	numericCursor        = regexp.MustCompile(`^-?[0-9]{1,40}(\.[0-9]{1,18})?$`)
)

type QueryIssuePage struct {
	Items      []Issue
	Total      int64
	NextCursor *string
	// FilterRedacted: a saved view's filter or sort refers to things the caller cannot see.
	FilterRedacted bool
}

type issueQueryBuilder struct {
	issueMutation
	prefixes  map[uuid.UUID]string
	args      []any
	remaining int
	saved     bool
	redacted  bool
}

func (m issueMutation) queryBuilder(ctx context.Context, saved bool) (*issueQueryBuilder, error) {
	projects, prefixes, err := issueProjects(ctx, m.q, m.actor, m.workspace, m.policy, nil, false)
	if err != nil {
		return nil, err
	}
	return &issueQueryBuilder{issueMutation: m, prefixes: prefixes, args: []any{m.workspace, projects}, remaining: 64, saved: saved}, nil
}

func (b *issueQueryBuilder) arg(value any, kind string) string {
	b.args = append(b.args, value)
	return fmt.Sprintf("$%d::%s", len(b.args), kind)
}

// statusCategoryIn is schoty_status_category(i.workspace_id,i.project_id,i.type_key,i.status) IN
// (categories), NULL included where the function gives NULL (a status its workflow lacks), so
// NOT and OR around it behave the same. Calling the function per row cost about 70 µs each,
// and a board column's plan could call it for every issue of the project once per status
// mapping (seconds per column). These two lookups are uncorrelated: PostgreSQL builds each
// once per query as a hash table and probes it per row.
func (b *issueQueryBuilder) statusCategoryIn(categories ...string) string {
	known := categorizedStatuses(b.arg(b.workspace, "uuid"))
	return "(CASE WHEN (i.project_id,i.type_key,i.status) IN (" + known + " AND s.category=ANY(" + b.arg(categories, "text[]") + ")) THEN true " +
		"WHEN (i.project_id,i.type_key,i.status) IN (" + known + ") THEN false END)"
}

// categorizedStatuses selects (project_id, type_key, status id) for every status of every
// type of the workspace that has a category, with that category as s.category: a bound
// workflow's statuses, or the built-in workflow's (whose ids are their categories), as
// schoty_status_category decides them. Callers may add conditions on s.category.
func categorizedStatuses(workspace string) string {
	return "SELECT t.project_id,t.type_key,s.id FROM project_type_configs t " +
		"LEFT JOIN workflow_versions v ON (v.workspace_id,v.workflow_id,v.version)=(t.workspace_id,t.workflow_id,t.workflow_version) " +
		"CROSS JOIN LATERAL (SELECT x->>'id',x->>'category' FROM jsonb_array_elements(v.definition->'statuses') x WHERE t.workflow_id IS NOT NULL " +
		"UNION ALL SELECT d,d FROM unnest('{backlog,todo,active,done,canceled}'::text[]) d WHERE t.workflow_id IS NULL) s(id,category) " +
		"WHERE t.workspace_id=" + workspace + " AND s.id IS NOT NULL AND s.category IS NOT NULL"
}

func (b *issueQueryBuilder) unavailable(err error) (string, error) {
	if !b.saved {
		return "", err
	}
	b.redacted = true
	return "NULL::boolean", nil
}

func (b *issueQueryBuilder) filter(ctx context.Context, node *api.IssueFilter, depth int) (string, error) {
	if node == nil {
		return "TRUE", nil
	}
	b.remaining--
	if b.remaining < 0 || depth > 8 {
		return "", ErrInvalidFilter
	}
	group := node.Kind == "and" || node.Kind == "or" || node.Kind == "not"
	if group {
		if node.Children == nil || node.Id != nil || node.Value != nil || node.Operator != nil {
			return "", ErrInvalidFilter
		}
		children := *node.Children
		if len(children) < 1 || len(children) > 16 || node.Kind == "not" && len(children) != 1 {
			return "", ErrInvalidFilter
		}
		fragments := make([]string, 0, len(children))
		for i := range children {
			fragment, err := b.filter(ctx, &children[i], depth+1)
			if err != nil {
				return "", err
			}
			fragments = append(fragments, fragment)
		}
		switch node.Kind {
		case "and":
			return "(" + strings.Join(fragments, " AND ") + ")", nil
		case "or":
			return "(" + strings.Join(fragments, " OR ") + ")", nil
		default:
			return "(NOT " + fragments[0] + ")", nil
		}
	}
	if node.Children != nil {
		return "", ErrInvalidFilter
	}
	switch node.Kind {
	case "assigned-to-me", "unassigned":
		// Resolved for whoever runs the query, so a shared view shows each person their own issues.
		if node.Id != nil || node.Value != nil || node.Operator != nil {
			return "", ErrInvalidFilter
		}
		active := "EXISTS (SELECT FROM issue_assignees a JOIN workspace_memberships m USING (workspace_id,user_id) " +
			"WHERE (a.workspace_id,a.issue_id)=(i.workspace_id,i.id) AND m.role<>'guest'"
		if node.Kind == "unassigned" {
			return "(NOT " + active + "))", nil
		}
		return active + " AND a.user_id=" + b.arg(b.actor, "uuid") + ")", nil
	case "milestone":
		if node.Id == nil || *node.Id == uuid.Nil || node.Value != nil || node.Operator != nil {
			return "", ErrInvalidFilter
		}
		var project uuid.UUID
		err := b.q.tx.QueryRow(ctx, `SELECT project_id FROM milestones WHERE workspace_id = $1 AND id = $2`, b.workspace, *node.Id).Scan(&project)
		if errors.Is(err, pgx.ErrNoRows) {
			return b.unavailable(ErrInvalidFilter)
		} else if err != nil {
			return "", err
		}
		if _, ok := b.prefixes[project]; !ok {
			return b.unavailable(ErrInvalidFilter)
		}
		return "i.milestone_id=" + b.arg(*node.Id, "uuid"), nil
	case "project", "assignee", "label":
		if node.Id == nil || *node.Id == uuid.Nil || node.Value != nil || node.Operator != nil {
			return "", ErrInvalidFilter
		}
		if node.Kind == "project" {
			if _, ok := b.prefixes[*node.Id]; !ok {
				return b.unavailable(ErrInvalidFilter)
			}
			return "i.project_id=" + b.arg(*node.Id, "uuid"), nil
		}
		if node.Kind == "label" {
			row, err := b.q.GetFilterLabel(ctx, sqlcdb.GetFilterLabelParams{WorkspaceID: b.workspace, ID: *node.Id})
			if errors.Is(err, pgx.ErrNoRows) {
				return b.unavailable(ErrInvalidFilter)
			}
			if err != nil {
				return "", err
			}
			if row.ProjectID != nil {
				if _, ok := b.prefixes[*row.ProjectID]; !ok {
					return b.unavailable(ErrInvalidFilter)
				}
			} else if b.policy.Role == access.Guest && len(b.prefixes) == 0 {
				return b.unavailable(ErrInvalidFilter)
			}
			return "EXISTS (SELECT FROM issue_labels l WHERE (l.workspace_id,l.issue_id)=(i.workspace_id,i.id) AND l.label_id=" + b.arg(*node.Id, "uuid") + ")", nil
		}
		ok, err := b.assigneeVisible(ctx, *node.Id)
		if err != nil {
			return "", err
		}
		if !ok {
			return b.unavailable(ErrInvalidFilter)
		}
		return "EXISTS (SELECT FROM issue_assignees a JOIN workspace_memberships m USING (workspace_id,user_id) WHERE (a.workspace_id,a.issue_id)=(i.workspace_id,i.id) AND m.role<>'guest' AND a.user_id=" + b.arg(*node.Id, "uuid") + ")", nil
	case "status-category":
		if node.Id != nil || node.Operator != nil || node.Value == nil || !api.StatusCategory(*node.Value).Valid() {
			return "", ErrInvalidFilter
		}
		return b.statusCategoryIn(*node.Value), nil
	case "epic":
		// The issues below a readable epic: its children, their children, and so on (ADR 0083).
		if node.Id == nil || *node.Id == uuid.Nil || node.Value != nil || node.Operator != nil {
			return "", ErrInvalidFilter
		}
		var project uuid.UUID
		var typeKey string
		err := b.q.tx.QueryRow(ctx, `SELECT project_id, type_key FROM issues WHERE workspace_id = $1 AND id = $2 AND deleted_at IS NULL`,
			b.workspace, *node.Id).Scan(&project, &typeKey)
		if errors.Is(err, pgx.ErrNoRows) {
			return b.unavailable(ErrInvalidFilter)
		} else if err != nil {
			return "", err
		}
		if _, ok := b.prefixes[project]; !ok || typeKey != "epic" {
			return b.unavailable(ErrInvalidFilter)
		}
		return "i.id IN (WITH RECURSIVE below(id) AS (SELECT c.id FROM issues c WHERE c.workspace_id=$1 AND c.parent_id=" + b.arg(*node.Id, "uuid") +
			" UNION SELECT c.id FROM issues c JOIN below ON c.parent_id=below.id WHERE c.workspace_id=$1) SELECT id FROM below)", nil
	case "type", "status", "priority":
		if node.Id != nil || node.Operator != nil || node.Value == nil || !typeKeyPattern.MatchString(*node.Value) {
			return "", ErrInvalidFilter
		}
		column := "i.type_key"
		switch node.Kind {
		case "status":
			column = "i.status"
		case "priority":
			column = "i.priority"
			if !slices.Contains([]string{"none", "low", "medium", "high", "urgent"}, *node.Value) {
				return "", ErrInvalidFilter
			}
		}
		return column + "=" + b.arg(*node.Value, "text"), nil
	case "start-date", "due-date":
		if node.Id != nil || node.Value == nil || node.Operator == nil {
			return "", ErrInvalidFilter
		}
		date, err := time.Parse(time.DateOnly, *node.Value)
		if err != nil || date.Year() < 1 {
			return "", ErrInvalidFilter
		}
		symbol := comparison(string(*node.Operator))
		if symbol == "" {
			return "", ErrInvalidFilter
		}
		column := "i.start_date"
		if node.Kind == "due-date" {
			column = "i.due_date"
		}
		return column + symbol + b.arg(*node.Value, "text") + "::date", nil
	case "custom-field":
		if node.Id == nil || *node.Id == uuid.Nil || node.Value == nil || node.Operator == nil {
			return "", ErrInvalidFilter
		}
		def, ok, err := b.readableField(ctx, *node.Id)
		if err != nil {
			return "", err
		}
		if !ok {
			return b.unavailable(ErrInvalidFilter)
		}
		raw, err := customfield.Filter(def, string(*node.Operator), *node.Value)
		if errors.Is(err, customfield.ErrFilter) {
			return b.unavailable(ErrInvalidFilter)
		}
		if err != nil {
			return "", err
		}
		if customfield.IsUser(def.Kind) {
			visible, err := b.assigneeVisible(ctx, (*raw.Ids)[0])
			if err != nil {
				return "", err
			}
			if !visible {
				return b.unavailable(ErrInvalidFilter)
			}
		}
		value, err := json.Marshal(raw)
		if err != nil {
			return "", err
		}
		return "schoty_issue_matches_custom(i.workspace_id,i.id,i.project_id,i.type_key," + b.arg(*node.Id, "uuid") +
			"," + b.arg(string(*node.Operator), "text") + "," + b.arg(string(value), "jsonb") + ")", nil
	default:
		return "", ErrInvalidFilter
	}
}

func comparison(operator string) string {
	switch operator {
	case "eq":
		return "="
	case "lt":
		return "<"
	case "lte":
		return "<="
	case "gt":
		return ">"
	case "gte":
		return ">="
	}
	return ""
}

func (b *issueQueryBuilder) assigneeVisible(ctx context.Context, user uuid.UUID) (bool, error) {
	member, err := b.q.GetWorkspaceMember(ctx, sqlcdb.GetWorkspaceMemberParams{WorkspaceID: b.workspace, UserID: user})
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if !member.Active || access.WorkspaceRole(member.Role) == access.Guest {
		return false, nil
	}
	policy := access.Workspace{Active: true, Role: access.WorkspaceRole(member.Role)}
	for project := range b.prefixes {
		_, err := getProject(ctx, b.q, user, b.workspace, project, policy)
		if errors.Is(err, ErrNotFound) {
			continue
		}
		return err == nil, err
	}
	return false, nil
}

func (b *issueQueryBuilder) readableField(ctx context.Context, id uuid.UUID) (api.FieldDefinitionInput, bool, error) {
	projects, err := b.q.ListReadableFieldBindings(ctx, sqlcdb.ListReadableFieldBindingsParams{WorkspaceID: b.workspace, FieldID: id})
	if err != nil {
		return api.FieldDefinitionInput{}, false, err
	}
	if !slices.ContainsFunc(projects, func(p uuid.UUID) bool { _, ok := b.prefixes[p]; return ok }) {
		return api.FieldDefinitionInput{}, false, nil
	}
	row, err := b.q.GetFieldDefinition(ctx, sqlcdb.GetFieldDefinitionParams{WorkspaceID: b.workspace, ID: id})
	if err != nil {
		return api.FieldDefinitionInput{}, false, err
	}
	def, err := fieldDefinition(row)
	return def.Definition, def.Definition.Active, err
}

type issueOrdering struct{ expression, cast, direction string }

func (b *issueQueryBuilder) order(ctx context.Context, sort *api.IssueSort) (issueOrdering, error) {
	order := issueOrdering{expression: `i.id::text COLLATE "C"`, cast: "text", direction: "ASC"}
	if sort == nil {
		return order, nil
	}
	switch sort.Direction {
	case "asc":
	case "desc":
		order.direction = "DESC"
	default:
		return order, ErrInvalidSort
	}
	if (sort.Field == "custom-field") != (sort.FieldId != nil) {
		return order, ErrInvalidSort
	}
	switch sort.Field {
	case "id":
	case "title":
		order.expression = `lower(i.title) COLLATE "C"`
	case "created-at":
		order.expression = `to_char(i.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US') COLLATE "C"`
	case "updated-at":
		order.expression = `to_char(i.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US') COLLATE "C"`
	case "due-date":
		order.expression = `to_char(i.due_date::timestamp,'YYYY-MM-DD') COLLATE "C"`
	case "priority":
		order.expression = "CASE i.priority WHEN 'urgent' THEN 4 WHEN 'high' THEN 3 WHEN 'medium' THEN 2 WHEN 'low' THEN 1 ELSE 0 END"
		order.cast = "numeric"
	case "custom-field":
		def, ok, err := b.readableField(ctx, *sort.FieldId)
		if err != nil {
			return order, err
		}
		if !ok {
			if !b.saved {
				return order, ErrInvalidSort
			}
			b.redacted = true
			return order, nil
		}
		var expression string
		switch def.Kind {
		case "short-text":
			expression = `lower(v.value->>'text') COLLATE "C"`
		case "integer":
			expression = "(v.value->>'integer')::numeric"
			order.cast = "numeric"
		case "decimal":
			expression = "(v.value->>'decimal')::numeric"
			order.cast = "numeric"
		case "date":
			expression = `(v.value->>'date') COLLATE "C"`
		case "datetime":
			expression = `to_char((v.value->>'dateTime')::timestamptz AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US') COLLATE "C"`
		case "boolean":
			expression = `(v.value->>'boolean') COLLATE "C"`
		case "single-select":
			// In the order of the field's options (QA A17-4).
			var options []uuid.UUID
			if def.Options != nil {
				for _, o := range *def.Options {
					options = append(options, o.Id)
				}
			}
			expression = "array_position(" + b.arg(options, "uuid[]") + ", (v.value->'ids'->>0)::uuid)"
			order.cast = "numeric"
		default:
			if !b.saved {
				return order, ErrInvalidSort
			}
			b.redacted = true
			return order, nil
		}
		order.expression = "(SELECT " + expression + " FROM issue_field_values v JOIN field_bindings f ON " +
			"(f.workspace_id,f.project_id,f.type_key,f.field_id)=(i.workspace_id,i.project_id,i.type_key,v.field_id) " +
			"JOIN project_type_configs t ON (t.workspace_id,t.project_id,t.type_key)=(i.workspace_id,i.project_id,i.type_key) AND t.active " +
			"WHERE (v.workspace_id,v.issue_id)=(i.workspace_id,i.id) AND v.field_id=" + b.arg(*sort.FieldId, "uuid") + ")"
	default:
		return order, ErrInvalidSort
	}
	return order, nil
}

// QueryIssues runs an issue query. With childCounts, each issue carries the counts of its
// live direct children in readable projects, all and done (ADR 0083). hide applies a board's
// hideClosedAfterDays and hideReleased to a board filtered in the client (ADR 0112, ADR 0119).
func (s *Service) QueryIssues(ctx context.Context, actor, workspace uuid.UUID, input api.IssueQuery, cursor *string, limit int32, childCounts bool, hide ClosedHiding) (QueryIssuePage, error) {
	if hide.Days < 0 || hide.Days > maxClosedDays {
		return QueryIssuePage{}, ErrInvalidHideClosed
	}
	var page QueryIssuePage
	err := s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		m := issueMutation{q: q, workspace: workspace, actor: actor, policy: current.policy()}
		var err error
		if page, err = m.queryIssues(ctx, input, uuid.Nil, 0, nil, hide, cursor, limit); err != nil || !childCounts {
			return err
		}
		return m.countChildren(ctx, page.Items)
	})
	return page, err
}

func (m issueMutation) countChildren(ctx context.Context, items []Issue) error {
	projects, _, err := issueProjects(ctx, m.q, m.actor, m.workspace, m.policy, nil, false)
	if err != nil {
		return err
	}
	parents := make([]uuid.UUID, len(items))
	counts := make(map[uuid.UUID]*api.IssueChildCounts, len(items))
	for i := range items {
		parents[i] = items[i].ID
		items[i].ChildCounts = &api.IssueChildCounts{}
		counts[items[i].ID] = items[i].ChildCounts
	}
	rows, err := m.q.CountIssueChildren(ctx, sqlcdb.CountIssueChildrenParams{WorkspaceID: m.workspace, ParentIds: parents, ProjectIds: projects})
	for _, row := range rows {
		*counts[row.ParentID] = api.IssueChildCounts{Total: row.Total, Done: row.Done}
	}
	return err
}

// SQL fragments are selected from fixed operations only. Even AST leaf values,
// cursor values and sorts use bound parameters or allowlisted expressions.
// hide.Days > 0 leaves out issues whose status is in the done or canceled category and that
// entered it more than that many days ago (a board's hideClosedAfterDays, ADR 0112); hide.Released
// those whose milestone is released (hideReleased, ADR 0119).
func (m issueMutation) queryIssues(ctx context.Context, input api.IssueQuery, view uuid.UUID, version int64, board *boardScope, hide ClosedHiding, cursor *string, limit int32) (QueryIssuePage, error) {
	page := QueryIssuePage{Items: []Issue{}}
	b, err := m.queryBuilder(ctx, view != uuid.Nil)
	if err != nil {
		return page, err
	}
	filter, err := b.filter(ctx, input.Filter, 0)
	if err != nil {
		return page, err
	}
	order, err := b.order(ctx, input.Sort)
	if err != nil {
		return page, err
	}
	page.FilterRedacted = b.redacted
	switch {
	case board != nil && board.Backlog != nil:
		order = b.rankOrder(*board.Backlog, nil)
	case board != nil:
		filter = "(" + filter + ") AND " + b.columnCondition(view, board.Column)
		if board.Column != nil && input.Sort == nil {
			order = b.rankOrder(view, board.Column)
		}
	}
	if hide.Days > 0 {
		filter = "(" + filter + ") AND " + b.recentlyClosed(hide.Days)
	}
	if hide.Released {
		filter = "(" + filter + ") AND " + b.unreleasedOrOpen()
	}
	identity, err := resultIdentity(struct {
		Actor, Workspace, View uuid.UUID
		Version                int64
		Board                  *boardScope
		ClosedDays             int32 `json:",omitempty"`
		ReleasedHidden         bool  `json:",omitempty"`
		Query                  api.IssueQuery
		Ordering               issueOrderingIdentity
	}{
		m.actor, m.workspace, view, version, board, hide.Days, hide.Released, input, issueOrderingIdentity{order.expression, order.direction},
	})
	if err != nil {
		return page, err
	}
	after, err := readResultCursor(cursor, identity, limit)
	if err != nil {
		return page, err
	}
	var sortValue *string
	if after.Value != nil {
		key := string(*after.Value)
		if !utf8.ValidString(key) || strings.ContainsRune(key, 0) || order.cast == "numeric" && !numericCursor.MatchString(key) {
			return page, ErrInvalidPage
		}
		sortValue = &key
	}
	compare := ">"
	if order.direction == "DESC" {
		compare = "<"
	}
	value := b.arg(sortValue, "text")
	if order.cast == "numeric" {
		value += "::numeric"
	}
	id := b.arg(after.ID, "uuid")
	has := b.arg(cursor != nil, "boolean")
	pageLimit := b.arg(limit+1, "int")
	query := "WITH matched AS MATERIALIZED (SELECT i.id," + order.expression + " AS sort_key FROM issues i " +
		"WHERE i.workspace_id=$1 AND i.project_id=ANY($2::uuid[]) AND i.deleted_at IS NULL AND (" + filter + ")), " +
		"page AS (SELECT id,sort_key FROM matched WHERE NOT " + has + " OR (" + value + " IS NOT NULL AND " +
		"(sort_key" + compare + value + " OR sort_key=" + value + " AND id>" + id + " OR sort_key IS NULL)) OR " +
		"(" + value + " IS NULL AND sort_key IS NULL AND id>" + id + ") ORDER BY sort_key " + order.direction +
		" NULLS LAST,id LIMIT " + pageLimit + ") " +
		"SELECT p.id,p.sort_key::text,c.total FROM (SELECT count(*) AS total FROM matched) c LEFT JOIN page p ON true " +
		"ORDER BY p.sort_key " + order.direction + " NULLS LAST,p.id"
	rows, err := m.q.tx.Query(ctx, query, b.args...)
	if err != nil {
		return page, err
	}
	type result struct {
		id    uuid.UUID
		value *string
	}
	var results []result
	for rows.Next() {
		var id *uuid.UUID
		var sortKey *string
		if err := rows.Scan(&id, &sortKey, &page.Total); err != nil {
			rows.Close()
			return page, err
		}
		if id != nil {
			results = append(results, result{*id, sortKey})
		}
	}
	if err := rows.Err(); err != nil {
		return page, err
	}
	if len(results) > int(limit) {
		results = results[:limit]
		last := results[len(results)-1]
		cursor := resultCursor{Query: identity, ID: last.id}
		if last.value != nil {
			key := []byte(*last.value)
			cursor.Value = &key
		}
		page.NextCursor = encodeResultCursor(cursor)
	}
	if len(results) == 0 {
		return page, nil
	}
	ids := make([]uuid.UUID, 0, len(results))
	for _, row := range results {
		ids = append(ids, row.id)
	}
	found, err := m.q.GetIssueQueryRows(ctx, sqlcdb.GetIssueQueryRowsParams{WorkspaceID: m.workspace, IssueIds: ids})
	if err != nil {
		return page, err
	}
	lookup := make(map[uuid.UUID]sqlcdb.Issue, len(found))
	for _, row := range found {
		lookup[row.ID] = row
	}
	ordered := make([]sqlcdb.Issue, 0, len(found))
	for _, id := range ids {
		ordered = append(ordered, lookup[id])
	}
	page.Items, err = m.loadIssues(ctx, ordered, b.prefixes)
	return page, err
}

type issueOrderingIdentity struct{ Expression, Direction string }

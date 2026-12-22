package tenancy

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"strings"
	"time"
	"unicode/utf8"

	"schoty/internal/access"
	"schoty/internal/api"
	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Configurable dashboards (V5-2, ADR 0050).

var ErrInvalidDashboard = errors.New("invalid dashboard")

const dashboardMaxWidgets, dashboardColumns = 24, 12

// dashboardCalendarIssues is the issue budget all calendar widgets of one dashboard share.
const dashboardCalendarIssues = 5000

type DashboardWidgetData struct {
	Kind      api.DashboardWidgetKind
	Forbidden bool
	// Error: the widget could not be evaluated (stored widget or view query invalid).
	Error    api.DashboardWidgetDataReason
	List     *QueryIssuePage
	Count    *api.DashboardCountData
	Calendar *Schedule
	MyWork   *Dashboard
}

type DashboardData struct {
	ID      uuid.UUID
	Version int64
	Today   time.Time
	Widgets []DashboardWidgetData
}

// validWidget checks the grid position and the fields each kind takes.
func validWidget(w api.DashboardWidget) bool {
	if w.X < 0 || w.X >= dashboardColumns || w.W < 1 || w.W > dashboardColumns || w.X+w.W > dashboardColumns ||
		w.Y < 0 || w.Y > 999 || w.H < 1 || w.H > 12 {
		return false
	}
	view := w.ViewId != nil && *w.ViewId != uuid.Nil
	switch w.Kind {
	case api.ViewList:
		return view && w.Limit != nil && *w.Limit >= 1 && *w.Limit <= 50 && w.GroupBy == nil && w.Days == nil
	case api.ViewCount:
		return view && w.Limit == nil && w.Days == nil && (w.GroupBy == nil || w.GroupBy.Valid())
	case api.Calendar:
		return view && w.Days != nil && *w.Days >= 1 && *w.Days <= 60 && w.Limit == nil && w.GroupBy == nil
	case api.MyWork:
		return w.ViewId == nil && w.Limit == nil && w.GroupBy == nil && w.Days == nil
	}
	return false
}

// validLayout: at most 24 valid widgets, none overlapping.
func validLayout(widgets []api.DashboardWidget) bool {
	if len(widgets) > dashboardMaxWidgets {
		return false
	}
	for i, w := range widgets {
		if !validWidget(w) {
			return false
		}
		for _, other := range widgets[:i] {
			if overlaps(w, other) {
				return false
			}
		}
	}
	return true
}

func overlaps(a, b api.DashboardWidget) bool {
	return a.X < b.X+b.W && b.X < a.X+a.W && a.Y < b.Y+b.H && b.Y < a.Y+a.H
}

func (m issueMutation) visibleDashboard(ctx context.Context, id uuid.UUID) (sqlcdb.Dashboard, bool, error) {
	row, err := m.q.GetDashboard(ctx, sqlcdb.GetDashboardParams{WorkspaceID: m.workspace, ID: id})
	if err != nil {
		return row, false, missingIssue(err)
	}
	read, edit, err := access.DashboardPermissions(ctx, m.q.Queries, m.actor, m.policy, row)
	if err == nil && (!read || row.DeletedAt != nil) {
		err = ErrNotFound
	}
	return row, edit, err
}

// storedWidgets decodes a dashboard's widgets one element at a time. Entries that are not
// a widget of a known kind (only possible through a database edit) are skipped and
// logged, so one bad entry cannot break reads. GET and data use the same list, so their
// positions agree.
func storedWidgets(id uuid.UUID, raw []byte) []api.DashboardWidget {
	var elements []json.RawMessage
	if err := json.Unmarshal(raw, &elements); err != nil {
		slog.Warn("dashboard widgets unreadable", "dashboard", id)
		return []api.DashboardWidget{}
	}
	out := make([]api.DashboardWidget, 0, len(elements))
	for i, e := range elements {
		var w api.DashboardWidget
		if json.Unmarshal(e, &w) != nil || !w.Kind.Valid() {
			slog.Warn("dashboard widget skipped", "dashboard", id, "index", i)
			continue
		}
		out = append(out, w)
	}
	return out
}

// dashboardValue hides, from callers who cannot edit the dashboard, the ids of views they
// cannot read.
func (m issueMutation) dashboardValue(ctx context.Context, row sqlcdb.Dashboard, edit bool) (api.Dashboard, error) {
	value := api.Dashboard{Id: row.ID, Name: row.Name, OwnerId: row.OwnerID, Scope: api.DashboardScope(row.Scope),
		ScopeId: row.ProjectID, Version: row.Version, CanEdit: edit, Widgets: storedWidgets(row.ID, row.Widgets)}
	if edit {
		return value, nil
	}
	readable := map[uuid.UUID]bool{}
	for i, w := range value.Widgets {
		if w.ViewId == nil {
			continue
		}
		ok, seen := readable[*w.ViewId]
		if !seen {
			_, _, err := m.visibleView(ctx, *w.ViewId)
			if err != nil && !errors.Is(err, ErrNotFound) {
				return value, err
			}
			ok = err == nil
			readable[*w.ViewId] = ok
		}
		if !ok {
			value.Widgets[i].ViewId = nil
		}
	}
	return value, nil
}

// proposedDashboard validates the input and the caller's edit right on the new scope. Every
// widget's view must be readable by the caller unless it is in kept (already on the
// dashboard), so an editor can save a shared dashboard holding a view only others can read.
// name is the dashboard's current name on update.
func (m issueMutation) proposedDashboard(ctx context.Context, owner uuid.UUID, input api.DashboardInput, name string, kept map[uuid.UUID]bool) (sqlcdb.Dashboard, error) {
	row := sqlcdb.Dashboard{WorkspaceID: m.workspace, OwnerID: owner, Name: strings.TrimSpace(input.Name), Scope: string(input.Scope)}
	if len(row.Name) == 0 || strings.ContainsRune(row.Name, 0) || utf8.RuneCountInString(row.Name) > 200 {
		return row, ErrInvalidDashboard
	}
	if err := lineText("name", row.Name, name); err != nil {
		return row, err
	}
	switch input.Scope {
	case api.DashboardScopeProject:
		if input.ScopeId == nil || *input.ScopeId == uuid.Nil {
			return row, ErrInvalidDashboard
		}
		row.ProjectID = input.ScopeId
	case api.DashboardScopePersonal, api.DashboardScopeWorkspace:
		if input.ScopeId != nil {
			return row, ErrInvalidDashboard
		}
	default:
		return row, ErrInvalidDashboard
	}
	read, edit, err := access.DashboardPermissions(ctx, m.q.Queries, m.actor, m.policy, row)
	if err != nil {
		return row, err
	}
	if !read {
		return row, ErrNotFound
	}
	if !edit {
		return row, ErrForbidden
	}
	if !validLayout(input.Widgets) {
		return row, ErrInvalidDashboard
	}
	for _, w := range input.Widgets {
		if w.ViewId != nil && !kept[*w.ViewId] {
			if _, _, err := m.visibleView(ctx, *w.ViewId); errors.Is(err, ErrNotFound) {
				return row, ErrInvalidDashboard
			} else if err != nil {
				return row, err
			}
		}
	}
	widgets := input.Widgets
	if widgets == nil {
		widgets = []api.DashboardWidget{}
	}
	row.Widgets, err = json.Marshal(widgets)
	return row, err
}

func (s *Service) GetDashboard(ctx context.Context, actor, workspace, id uuid.UUID) (api.Dashboard, error) {
	var value api.Dashboard
	err := s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		m := issueMutation{q: q, workspace: workspace, actor: actor, policy: current.policy()}
		row, edit, err := m.visibleDashboard(ctx, id)
		if err != nil {
			return err
		}
		value, err = m.dashboardValue(ctx, row, edit)
		return err
	})
	return value, err
}

func (s *Service) ListDashboards(ctx context.Context, actor, workspace uuid.UUID, cursor *string, limit int32) (api.DashboardPage, error) {
	page := api.DashboardPage{Items: []api.Dashboard{}}
	after, err := pageStart(cursor, limit)
	if err != nil {
		return page, err
	}
	err = s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		m := issueMutation{q: q, workspace: workspace, actor: actor, policy: current.policy()}
		for {
			rows, err := q.ScanDashboards(ctx, sqlcdb.ScanDashboardsParams{WorkspaceID: workspace, AfterID: after})
			if err != nil {
				return err
			}
			for _, row := range rows {
				read, edit, err := access.DashboardPermissions(ctx, q.Queries, actor, current.policy(), row)
				if err != nil {
					return err
				}
				if !read {
					continue
				}
				if len(page.Items) == int(limit) {
					page.NextCursor = encodeCursor(page.Items[limit-1].Id)
					return nil
				}
				value, err := m.dashboardValue(ctx, row, edit)
				if err != nil {
					return err
				}
				page.Items = append(page.Items, value)
			}
			if len(rows) < 100 {
				return nil
			}
			after = rows[len(rows)-1].ID
		}
	})
	return page, err
}

func (s *Service) CreateDashboard(ctx context.Context, actor, workspace uuid.UUID, meta AuditMeta, input api.DashboardInput) (api.Dashboard, error) {
	var value api.Dashboard
	err := s.inWorkspace(ctx, actor, workspace, true, getWorkspace, func(q *tenantTx, current Workspace) error {
		m := issueMutation{q: q, workspace: workspace, actor: actor, policy: current.policy()}
		row, err := m.proposedDashboard(ctx, actor, input, "", nil)
		if err != nil {
			return err
		}
		row, err = q.CreateDashboard(ctx, sqlcdb.CreateDashboardParams{WorkspaceID: workspace, OwnerID: actor, Scope: row.Scope,
			ProjectID: row.ProjectID, Name: row.Name, Widgets: row.Widgets})
		if err != nil {
			return err
		}
		if err := record(ctx, q, actor, meta, workspace, "dashboard.created", "dashboard", row.ID, row.Version); err != nil {
			return err
		}
		value, err = m.dashboardValue(ctx, row, true)
		return err
	})
	return value, err
}

// ChangeDashboard replaces the dashboard, or deletes it when input is nil.
func (s *Service) ChangeDashboard(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta, tag *string, input *api.DashboardInput) (api.Dashboard, error) {
	var value api.Dashboard
	err := s.inWorkspace(ctx, actor, workspace, true, getWorkspace, func(q *tenantTx, current Workspace) error {
		m := issueMutation{q: q, workspace: workspace, actor: actor, policy: current.policy()}
		row, edit, err := m.visibleDashboard(ctx, id)
		if err != nil {
			return err
		}
		if !edit {
			return ErrForbidden
		}
		if err := checkVersion(tag, row.Version); err != nil {
			return err
		}
		if input == nil { // no dashboardValue: a row with bad widgets can still be deleted
			if row, err = q.DeleteDashboard(ctx, sqlcdb.DeleteDashboardParams{WorkspaceID: workspace, ID: id}); err != nil {
				return err
			}
			return record(ctx, q, actor, meta, workspace, "dashboard.deleted", "dashboard", id, row.Version)
		}
		kept := map[uuid.UUID]bool{}
		for _, w := range storedWidgets(row.ID, row.Widgets) {
			if w.ViewId != nil {
				kept[*w.ViewId] = true
			}
		}
		proposed, err := m.proposedDashboard(ctx, row.OwnerID, *input, row.Name, kept)
		if err != nil {
			return err
		}
		row, err = q.UpdateDashboard(ctx, sqlcdb.UpdateDashboardParams{WorkspaceID: workspace, ID: id, Scope: proposed.Scope,
			ProjectID: proposed.ProjectID, Name: proposed.Name, Widgets: proposed.Widgets})
		if err != nil {
			return err
		}
		if value, err = m.dashboardValue(ctx, row, true); err != nil {
			return err
		}
		return record(ctx, q, actor, meta, workspace, "dashboard.updated", "dashboard", id, row.Version)
	})
	return value, err
}

// countIssues counts the issues a saved view's filter matches for the caller, the same set
// as its results, optionally grouped. An issue with several assignees counts under each.
func (m issueMutation) countIssues(ctx context.Context, filter *api.IssueFilter, groupBy *api.DashboardWidgetGroupBy) (api.DashboardCountData, error) {
	var out api.DashboardCountData
	b, err := m.queryBuilder(ctx, true)
	if err != nil {
		return out, err
	}
	where, err := b.filter(ctx, filter, 0)
	if err != nil {
		return out, err
	}
	out.FilterRedacted = b.redacted
	cond := ` WHERE i.workspace_id = $1 AND i.project_id = ANY($2::uuid[]) AND i.deleted_at IS NULL AND (` + where + `)`
	if err := m.q.tx.QueryRow(ctx, `SELECT count(*) FROM issues i`+cond, b.args...).Scan(&out.Total); err != nil || groupBy == nil {
		return out, err
	}
	from, key := ` FROM issues i `, "i.priority"
	switch *groupBy {
	case api.DashboardWidgetGroupByStatusCategory:
		from, key = from+categoryJoins, issueCategory
	case api.DashboardWidgetGroupByAssignee:
		from, key = from+`LEFT JOIN issue_assignees a ON (a.workspace_id, a.issue_id) = (i.workspace_id, i.id)`, `COALESCE(a.user_id::text, 'none')`
	}
	rows, err := m.q.tx.Query(ctx, `SELECT `+key+`, count(*)`+from+cond+` GROUP BY 1 ORDER BY 2 DESC, 1`, b.args...)
	if err != nil {
		return out, err
	}
	groups, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (api.DashboardCountGroup, error) {
		var g api.DashboardCountGroup
		return g, r.Scan(&g.Key, &g.Count)
	})
	out.Groups = &groups
	return out, err
}

// invalidQuery reports errors of a view's stored filter or sort, which fail only its widget.
func invalidQuery(err error) bool {
	return errors.Is(err, ErrInvalidFilter) || errors.Is(err, ErrInvalidSort)
}

// DashboardData evaluates each widget with the caller's authorization. A widget whose view
// the caller cannot read, or that no longer exists, is Forbidden and carries no data; one
// that cannot be evaluated has an Error. Only database errors fail the request.
func (s *Service) DashboardData(ctx context.Context, actor, workspace, id uuid.UUID, zone string) (DashboardData, error) {
	var out DashboardData
	today, err := zoneToday(zone)
	if err != nil {
		return out, err
	}
	err = s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		m := issueMutation{q: q, workspace: workspace, actor: actor, policy: current.policy()}
		row, _, err := m.visibleDashboard(ctx, id)
		if err != nil {
			return err
		}
		widgets := storedWidgets(row.ID, row.Widgets)
		// Calendar widgets share one issue budget; once it is spent, later ones are truncated.
		budget := dashboardCalendarIssues
		out = DashboardData{ID: row.ID, Version: row.Version, Today: today, Widgets: make([]DashboardWidgetData, len(widgets))}
		for i, w := range widgets {
			d := &out.Widgets[i]
			d.Kind = w.Kind
			if !validWidget(w) {
				slog.Warn("dashboard widget invalid", "dashboard", row.ID, "index", i)
				d.Error = api.InvalidWidget
				continue
			}
			if w.Kind == api.MyWork {
				work, err := m.personalDashboard(ctx, today)
				if err != nil {
					return err
				}
				d.MyWork = &work
				continue
			}
			view, _, err := m.visibleView(ctx, *w.ViewId)
			if errors.Is(err, ErrNotFound) {
				d.Forbidden = true
				continue
			} else if err != nil {
				return err
			}
			var query api.IssueQuery
			if err = json.Unmarshal(view.Query, &query); err == nil {
				switch w.Kind {
				case api.ViewList:
					var page QueryIssuePage
					if page, err = m.queryIssues(ctx, query, view.ID, view.Version, nil, ClosedHiding{}, nil, *w.Limit); err == nil {
						d.List = &page
					}
				case api.ViewCount:
					var count api.DashboardCountData
					if count, err = m.countIssues(ctx, query.Filter, w.GroupBy); err == nil {
						d.Count = &count
					}
				case api.Calendar:
					var schedule Schedule
					if schedule, err = m.schedule(ctx, ScheduleQuery{From: today, To: today.AddDate(0, 0, int(*w.Days)-1), ViewID: &view.ID,
						maxIssues: min(budget, scheduleMaxIssues)}); err == nil {
						d.Calendar = &schedule
						budget -= len(schedule.Issues)
					}
				}
			} else {
				err = ErrInvalidFilter
			}
			if invalidQuery(err) {
				slog.Warn("dashboard widget view query invalid", "dashboard", row.ID, "view", view.ID, "index", i)
				d.Error = api.InvalidFilter
			} else if err != nil {
				return err
			}
		}
		return nil
	})
	return out, err
}

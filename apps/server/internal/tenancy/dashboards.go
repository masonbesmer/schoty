package tenancy

import (
	"context"
	"encoding/json"
	"errors"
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

type DashboardWidgetData struct {
	Kind      api.DashboardWidgetKind
	Forbidden bool
	List      *QueryIssuePage
	Count     *api.DashboardCountData
	Calendar  *Schedule
	MyWork    *Dashboard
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

func overlaps(a, b api.DashboardWidget) bool {
	return a.X < b.X+b.W && b.X < a.X+a.W && a.Y < b.Y+b.H && b.Y < a.Y+a.H
}

func (m issueMutation) visibleDashboard(ctx context.Context, id uuid.UUID) (sqlcdb.Dashboard, bool, error) {
	row, err := m.q.GetDashboard(ctx, sqlcdb.GetDashboardParams{OrgID: m.org, ID: id})
	if err != nil {
		return row, false, missingIssue(err)
	}
	read, edit, err := access.DashboardPermissions(ctx, m.q.Queries, m.actor, m.policy, row)
	if err == nil && (!read || row.DeletedAt != nil) {
		err = ErrNotFound
	}
	return row, edit, err
}

func dashboardValue(row sqlcdb.Dashboard, edit bool) (api.Dashboard, error) {
	value := api.Dashboard{Id: row.ID, Name: row.Name, OwnerId: row.OwnerID, Scope: api.DashboardScope(row.Scope),
		ScopeId: row.ProjectID, Version: row.Version, CanEdit: edit}
	return value, json.Unmarshal(row.Widgets, &value.Widgets)
}

// proposedDashboard validates the input and the caller's edit right on the new scope. Every
// widget's view must be readable by the caller unless it is in kept (already on the
// dashboard), so an editor can save a shared dashboard holding a view only others can read.
func (m issueMutation) proposedDashboard(ctx context.Context, owner uuid.UUID, input api.DashboardInput, kept map[uuid.UUID]bool) (sqlcdb.Dashboard, error) {
	row := sqlcdb.Dashboard{OrgID: m.org, OwnerID: owner, Name: strings.TrimSpace(input.Name), Scope: string(input.Scope)}
	if len(row.Name) == 0 || strings.ContainsRune(row.Name, 0) || utf8.RuneCountInString(row.Name) > 200 {
		return row, ErrInvalidDashboard
	}
	switch input.Scope {
	case api.DashboardScopeProject:
		if input.ScopeId == nil || *input.ScopeId == uuid.Nil {
			return row, ErrInvalidDashboard
		}
		row.ProjectID = input.ScopeId
	case api.DashboardScopePersonal, api.DashboardScopeOrg:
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
	if len(input.Widgets) > dashboardMaxWidgets {
		return row, ErrInvalidDashboard
	}
	for i, w := range input.Widgets {
		if !validWidget(w) {
			return row, ErrInvalidDashboard
		}
		for _, other := range input.Widgets[:i] {
			if overlaps(w, other) {
				return row, ErrInvalidDashboard
			}
		}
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

func (s *Service) GetDashboard(ctx context.Context, actor, org, id uuid.UUID) (api.Dashboard, error) {
	var value api.Dashboard
	err := s.inOrganization(ctx, actor, org, false, getOrganization, func(q *tenantTx, current Organization) error {
		row, edit, err := issueMutation{q: q, org: org, actor: actor, policy: current.policy()}.visibleDashboard(ctx, id)
		if err != nil {
			return err
		}
		value, err = dashboardValue(row, edit)
		return err
	})
	return value, err
}

func (s *Service) ListDashboards(ctx context.Context, actor, org uuid.UUID, cursor *string, limit int32) (api.DashboardPage, error) {
	page := api.DashboardPage{Items: []api.Dashboard{}}
	after, err := pageStart(cursor, limit)
	if err != nil {
		return page, err
	}
	err = s.inOrganization(ctx, actor, org, false, getOrganization, func(q *tenantTx, current Organization) error {
		for {
			rows, err := q.ScanDashboards(ctx, sqlcdb.ScanDashboardsParams{OrgID: org, AfterID: after})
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
				value, err := dashboardValue(row, edit)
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

func (s *Service) CreateDashboard(ctx context.Context, actor, org uuid.UUID, meta AuditMeta, input api.DashboardInput) (api.Dashboard, error) {
	var value api.Dashboard
	err := s.inOrganization(ctx, actor, org, true, getOrganization, func(q *tenantTx, current Organization) error {
		m := issueMutation{q: q, org: org, actor: actor, policy: current.policy()}
		row, err := m.proposedDashboard(ctx, actor, input, nil)
		if err != nil {
			return err
		}
		row, err = q.CreateDashboard(ctx, sqlcdb.CreateDashboardParams{OrgID: org, OwnerID: actor, Scope: row.Scope,
			ProjectID: row.ProjectID, Name: row.Name, Widgets: row.Widgets})
		if err != nil {
			return err
		}
		if err := record(ctx, q, actor, meta, org, "dashboard.created", "dashboard", row.ID, row.Version); err != nil {
			return err
		}
		value, err = dashboardValue(row, true)
		return err
	})
	return value, err
}

// ChangeDashboard replaces the dashboard, or deletes it when input is nil.
func (s *Service) ChangeDashboard(ctx context.Context, actor, org, id uuid.UUID, meta AuditMeta, tag *string, input *api.DashboardInput) (api.Dashboard, error) {
	var value api.Dashboard
	err := s.inOrganization(ctx, actor, org, true, getOrganization, func(q *tenantTx, current Organization) error {
		m := issueMutation{q: q, org: org, actor: actor, policy: current.policy()}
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
		operation := "dashboard.deleted"
		if input == nil {
			row, err = q.DeleteDashboard(ctx, sqlcdb.DeleteDashboardParams{OrgID: org, ID: id})
		} else {
			operation = "dashboard.updated"
			var stored []api.DashboardWidget
			if err := json.Unmarshal(row.Widgets, &stored); err != nil {
				return err
			}
			kept := map[uuid.UUID]bool{}
			for _, w := range stored {
				if w.ViewId != nil {
					kept[*w.ViewId] = true
				}
			}
			proposed, err := m.proposedDashboard(ctx, row.OwnerID, *input, kept)
			if err != nil {
				return err
			}
			row, err = q.UpdateDashboard(ctx, sqlcdb.UpdateDashboardParams{OrgID: org, ID: id, Scope: proposed.Scope,
				ProjectID: proposed.ProjectID, Name: proposed.Name, Widgets: proposed.Widgets})
			if err != nil {
				return err
			}
		}
		if err != nil {
			return err
		}
		if value, err = dashboardValue(row, true); err != nil {
			return err
		}
		return record(ctx, q, actor, meta, org, operation, "dashboard", id, row.Version)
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
	cond := ` WHERE i.org_id = $1 AND i.project_id = ANY($2::uuid[]) AND i.deleted_at IS NULL AND (` + where + `)`
	if err := m.q.tx.QueryRow(ctx, `SELECT count(*) FROM issues i`+cond, b.args...).Scan(&out.Total); err != nil || groupBy == nil {
		return out, err
	}
	from, key := ` FROM issues i `, "i.priority"
	switch *groupBy {
	case api.DashboardWidgetGroupByStatusCategory:
		from, key = from+categoryJoins, issueCategory
	case api.DashboardWidgetGroupByAssignee:
		from, key = from+`LEFT JOIN issue_assignees a ON (a.org_id, a.issue_id) = (i.org_id, i.id)`, `COALESCE(a.user_id::text, 'none')`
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

// DashboardData evaluates each widget with the caller's authorization. A widget whose view
// the caller cannot read, or that no longer exists, is Forbidden and carries no data.
func (s *Service) DashboardData(ctx context.Context, actor, org, id uuid.UUID, zone string) (DashboardData, error) {
	var out DashboardData
	today, err := zoneToday(zone)
	if err != nil {
		return out, err
	}
	err = s.inOrganization(ctx, actor, org, false, getOrganization, func(q *tenantTx, current Organization) error {
		m := issueMutation{q: q, org: org, actor: actor, policy: current.policy()}
		row, _, err := m.visibleDashboard(ctx, id)
		if err != nil {
			return err
		}
		var widgets []api.DashboardWidget
		if err := json.Unmarshal(row.Widgets, &widgets); err != nil {
			return err
		}
		out = DashboardData{ID: row.ID, Version: row.Version, Today: today, Widgets: make([]DashboardWidgetData, len(widgets))}
		for i, w := range widgets {
			d := &out.Widgets[i]
			d.Kind = w.Kind
			if !validWidget(w) { // only an imported archive could hold one
				d.Forbidden = true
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
			if err := json.Unmarshal(view.Query, &query); err != nil {
				return err
			}
			switch w.Kind {
			case api.ViewList:
				page, err := m.queryIssues(ctx, query, view.ID, view.Version, nil, nil, *w.Limit)
				if err != nil {
					return err
				}
				d.List = &page
			case api.ViewCount:
				count, err := m.countIssues(ctx, query.Filter, w.GroupBy)
				if err != nil {
					return err
				}
				d.Count = &count
			case api.Calendar:
				schedule, err := m.schedule(ctx, ScheduleQuery{From: today, To: today.AddDate(0, 0, int(*w.Days)-1), ViewID: &view.ID})
				if err != nil {
					return err
				}
				d.Calendar = &schedule
			}
		}
		return nil
	})
	return out, err
}

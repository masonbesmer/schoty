package tenancy

import (
	"context"
	"time"

	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Dashboard is the caller's personal overview in one workspace (V2-6). "Open" means
// the issue's status category is not done or canceled in its bound workflow.
type Dashboard struct {
	Today                             time.Time
	Overdue, DueToday, Upcoming, Rest []Issue
	CreatedByMe                       []Issue
	Unread                            int64
}

const dashboardAssignedLimit, dashboardCreatedLimit = 100, 10

// openIssues selects open, non-trashed issues in readable projects ($2) that match cond.
const openIssues = `SELECT i.id FROM issues i
	JOIN project_type_configs t ON (t.workspace_id, t.project_id, t.type_key) = (i.workspace_id, i.project_id, i.type_key)
	LEFT JOIN workflow_versions v ON (v.workspace_id, v.workflow_id, v.version) = (t.workspace_id, t.workflow_id, t.workflow_version)
	LEFT JOIN LATERAL jsonb_to_recordset(v.definition->'statuses') AS s(id text, category text) ON s.id = i.status
	WHERE i.workspace_id = $1 AND i.project_id = ANY($2::uuid[]) AND i.deleted_at IS NULL
	AND COALESCE(s.category, CASE WHEN t.workflow_id IS NULL THEN i.status ELSE '' END) NOT IN ('done', 'canceled') AND `

func (m issueMutation) dashboardIssues(ctx context.Context, prefixes map[uuid.UUID]string, query string, args ...any) ([]Issue, error) {
	rows, err := m.q.tx.Query(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
	if err != nil || len(ids) == 0 {
		return []Issue{}, err
	}
	found, err := m.q.GetIssueQueryRows(ctx, sqlcdb.GetIssueQueryRowsParams{WorkspaceID: m.workspace, IssueIds: ids})
	if err != nil {
		return nil, err
	}
	lookup := make(map[uuid.UUID]sqlcdb.Issue, len(found))
	for _, row := range found {
		lookup[row.ID] = row
	}
	ordered := make([]sqlcdb.Issue, 0, len(ids))
	for _, id := range ids {
		if row, ok := lookup[id]; ok {
			ordered = append(ordered, row)
		}
	}
	return m.loadIssues(ctx, ordered, prefixes)
}

// zoneToday is today's date (UTC midnight) in the IANA time zone.
func zoneToday(zone string) (time.Time, error) {
	loc, err := time.LoadLocation(zone)
	if err != nil || zone == "" || zone == "Local" || len(zone) > 64 {
		return time.Time{}, IssueFieldError{Field: "timeZone", Code: "invalid_time_zone"}
	}
	now := time.Now().In(loc)
	return time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC), nil
}

// PersonalDashboard buckets open issues assigned to the caller by due date in their time
// zone: overdue, today, the next seven days, and the rest (later or no due date).
func (s *Service) PersonalDashboard(ctx context.Context, actor, workspace uuid.UUID, zone string) (Dashboard, error) {
	today, err := zoneToday(zone)
	if err != nil {
		return Dashboard{}, err
	}
	var d Dashboard
	err = s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		d, err = issueMutation{q: q, actor: actor, workspace: workspace, policy: current.policy()}.personalDashboard(ctx, today)
		return err
	})
	return d, err
}

func (m issueMutation) personalDashboard(ctx context.Context, today time.Time) (Dashboard, error) {
	d := Dashboard{Today: today, Overdue: []Issue{}, DueToday: []Issue{}, Upcoming: []Issue{}, Rest: []Issue{}}
	projects, prefixes, err := issueProjects(ctx, m.q, m.actor, m.workspace, m.policy, nil, false)
	if err != nil {
		return d, err
	}
	assigned, err := m.dashboardIssues(ctx, prefixes, openIssues+`EXISTS (SELECT FROM issue_assignees a
		WHERE (a.workspace_id, a.issue_id, a.user_id) = (i.workspace_id, i.id, $3)) ORDER BY i.due_date NULLS LAST, i.id LIMIT $4`,
		m.workspace, projects, m.actor, dashboardAssignedLimit)
	if err != nil {
		return d, err
	}
	for _, issue := range assigned {
		due := issue.DueDate
		switch {
		case !due.Valid || due.Time.After(today.AddDate(0, 0, 7)):
			d.Rest = append(d.Rest, issue)
		case due.Time.Before(today):
			d.Overdue = append(d.Overdue, issue)
		case due.Time.Equal(today):
			d.DueToday = append(d.DueToday, issue)
		default:
			d.Upcoming = append(d.Upcoming, issue)
		}
	}
	if d.CreatedByMe, err = m.dashboardIssues(ctx, prefixes, openIssues+`i.creator_id = $3 ORDER BY i.id DESC LIMIT $4`,
		m.workspace, projects, m.actor, dashboardCreatedLimit); err != nil {
		return d, err
	}
	return d, m.q.tx.QueryRow(ctx, `SELECT count(*) `+notificationVisible+` AND n.read_at IS NULL`, m.workspace, m.actor, projects).Scan(&d.Unread)
}

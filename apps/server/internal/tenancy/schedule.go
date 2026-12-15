package tenancy

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strconv"
	"time"

	"schoty/internal/api"
	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

// Calendar/timeline data and reschedule plans (V5-1, ADR 0049).

const (
	scheduleMaxDays       = 400
	scheduleMaxIssues     = 2000
	scheduleMaxMilestones = 500
	rescheduleMaxIssues   = 500
	rescheduleMaxPlans    = 20 // live plans per caller and workspace
)

var (
	ErrRescheduleTooLarge  = errors.New("reschedule: too many successors")
	ErrReschedulePlan      = errors.New("reschedule: unknown, expired or mismatched plan")
	ErrReschedulePlanStale = errors.New("reschedule: issues changed since the preview")
)

type ScheduleQuery struct {
	From, To time.Time
	ViewID   *uuid.UUID
	Filter   *api.IssueFilter
	// maxIssues caps the issues returned (scheduleMaxIssues for the API, a dashboard's
	// remaining budget for calendar widgets).
	maxIssues int
}

type ScheduleIssue struct {
	ID, ProjectID        uuid.UUID
	Key, Title, Category string
	StartDate, DueDate   pgtype.Date
	AssigneeIDs          []uuid.UUID
	Version              int64
}

type Schedule struct {
	From, To     time.Time
	Issues       []ScheduleIssue
	Milestones   []Milestone
	Dependencies [][2]uuid.UUID
	Truncated    bool
	// MilestonesTruncated: more than scheduleMaxMilestones milestones matched.
	MilestonesTruncated bool
	// FilterRedacted: the view's filter refers to things the caller cannot see; those
	// conditions match nothing for them.
	FilterRedacted bool
}

type RescheduleChange struct {
	Issue                        api.RelatedIssue
	Version                      int64
	OldStart, OldDue, Start, Due pgtype.Date
}

type RescheduleConflict struct {
	Issue  api.RelatedIssue
	Reason string
}

type ReschedulePlan struct {
	Changes   []RescheduleChange
	Conflicts []RescheduleConflict
}

type ReschedulePreview struct {
	ReschedulePlan
	Token     string
	ExpiresAt time.Time
}

// scheduleRow is an issue with its status category (scheduleColumns).
type scheduleRow struct {
	ID, ProjectID      uuid.UUID
	Number             int64
	Title              string
	Version            int64
	StartDate, DueDate pgtype.Date
	Category           string
}

const scheduleColumns = `i.id, i.project_id, i.number, i.title, i.version, i.start_date, i.due_date, ` + issueCategory + ` FROM issues i ` + categoryJoins

func (m issueMutation) scheduleRows(ctx context.Context, query string, args ...any) ([]scheduleRow, error) {
	rows, err := m.q.tx.Query(ctx, `SELECT `+scheduleColumns+` `+query, args...)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[scheduleRow])
}

func dateArg(t time.Time) pgtype.Date { return pgtype.Date{Time: t, Valid: true} }

// Schedule returns dated issues of readable projects matching the filter or view that
// overlap [From, To], their projects' milestones in range, and blocks relations among them.
func (s *Service) Schedule(ctx context.Context, actor, workspace uuid.UUID, in ScheduleQuery) (Schedule, error) {
	// At most scheduleMaxDays days, both ends included.
	if in.To.Before(in.From) || in.To.Sub(in.From) >= scheduleMaxDays*24*time.Hour {
		return Schedule{}, IssueFieldError{Field: "to", Code: "invalid_range"}
	}
	if in.ViewID != nil && in.Filter != nil {
		return Schedule{}, IssueFieldError{Field: "filter", Code: "filter_and_view"}
	}
	in.maxIssues = scheduleMaxIssues
	var out Schedule
	err := s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		var err error
		out, err = issueMutation{q: q, workspace: workspace, actor: actor, policy: current.policy()}.schedule(ctx, in)
		return err
	})
	return out, err
}

func (m issueMutation) schedule(ctx context.Context, in ScheduleQuery) (Schedule, error) {
	out := Schedule{From: in.From, To: in.To, Issues: []ScheduleIssue{}, Milestones: []Milestone{}, Dependencies: [][2]uuid.UUID{}}
	q, workspace := m.q, m.workspace
	filter := in.Filter
	if in.ViewID != nil {
		row, _, err := m.visibleView(ctx, *in.ViewID)
		if err != nil {
			return out, err
		}
		var query api.IssueQuery
		if err := json.Unmarshal(row.Query, &query); err != nil {
			return out, err
		}
		filter = query.Filter
	}
	b, err := m.queryBuilder(ctx, in.ViewID != nil)
	if err != nil {
		return out, err
	}
	where, err := b.filter(ctx, filter, 0)
	if err != nil {
		return out, err
	}
	out.FilterRedacted = b.redacted
	from, to := b.arg(dateArg(in.From), "date"), b.arg(dateArg(in.To), "date")
	rows, err := m.scheduleRows(ctx, `WHERE i.workspace_id = $1 AND i.project_id = ANY($2::uuid[]) AND i.deleted_at IS NULL
		AND COALESCE(i.start_date, i.due_date) <= `+to+` AND COALESCE(i.due_date, i.start_date) >= `+from+` AND (`+where+`)
		ORDER BY COALESCE(i.start_date, i.due_date), i.id LIMIT `+b.arg(in.maxIssues+1, "int"), b.args...)
	if err != nil {
		return out, err
	}
	if len(rows) > in.maxIssues {
		rows, out.Truncated = rows[:in.maxIssues], true
	}
	ids := make([]uuid.UUID, len(rows))
	index := make(map[uuid.UUID]int, len(rows))
	// Milestones come from every readable project, or with a filter or view from
	// the projects of the returned issues.
	narrow := in.Filter != nil || in.ViewID != nil
	projects := b.args[1].([]uuid.UUID)
	if narrow {
		projects = nil
	}
	seen := map[uuid.UUID]bool{}
	for i, r := range rows {
		ids[i], index[r.ID] = r.ID, i
		out.Issues = append(out.Issues, ScheduleIssue{ID: r.ID, ProjectID: r.ProjectID, Key: b.prefixes[r.ProjectID] + "-" + strconv.FormatInt(r.Number, 10),
			Title: r.Title, Category: r.Category, StartDate: r.StartDate, DueDate: r.DueDate, AssigneeIDs: []uuid.UUID{}, Version: r.Version})
		if narrow && !seen[r.ProjectID] {
			seen[r.ProjectID] = true
			projects = append(projects, r.ProjectID)
		}
	}
	assignees, err := q.ListIssueAssignments(ctx, sqlcdb.ListIssueAssignmentsParams{WorkspaceID: workspace, IssueIds: ids})
	if err != nil {
		return out, err
	}
	for _, a := range assignees {
		i := index[a.IssueID]
		out.Issues[i].AssigneeIDs = append(out.Issues[i].AssigneeIDs, a.UserID)
	}
	edges, err := q.tx.Query(ctx, `SELECT from_issue_id, to_issue_id FROM issue_relations WHERE workspace_id = $1 AND kind = 'blocks'
		AND removed_at IS NULL AND from_issue_id = ANY($2) AND to_issue_id = ANY($2) ORDER BY from_issue_id, to_issue_id`, workspace, ids)
	if err != nil {
		return out, err
	}
	if out.Dependencies, err = pgx.CollectRows(edges, func(r pgx.CollectableRow) ([2]uuid.UUID, error) {
		var e [2]uuid.UUID
		return e, r.Scan(&e[0], &e[1])
	}); err != nil {
		return out, err
	}
	milestones, err := q.tx.Query(ctx, milestoneQuery+` WHERE m.workspace_id = $1 AND m.project_id = ANY($2)
		AND COALESCE(m.start_date, m.target_date) <= $4 AND COALESCE(m.target_date, m.start_date) >= $3
		ORDER BY COALESCE(m.start_date, m.target_date), m.id LIMIT $5`, workspace, projects, dateArg(in.From), dateArg(in.To), scheduleMaxMilestones+1)
	if err != nil {
		return out, err
	}
	if out.Milestones, err = pgx.CollectRows(milestones, func(r pgx.CollectableRow) (Milestone, error) { return scanMilestone(r) }); err != nil {
		return out, err
	}
	if len(out.Milestones) > scheduleMaxMilestones {
		out.Milestones, out.MilestonesTruncated = out.Milestones[:scheduleMaxMilestones], true
	}
	return out, nil
}

// rescheduleNode is an issue reached from the rescheduled one through blocks relations.
type rescheduleNode struct {
	Issue      api.RelatedIssue
	Version    int64
	Start, Due pgtype.Date
	Closed     bool
}

// planReschedule moves nodes[0] to start/due and shifts its blocks successors (edges are
// from→to indexes into nodes, every node reachable from nodes[0]). Nodes are evaluated
// in topological order; a node that starts on or before the latest due date of its
// predecessors moves to start the day after, keeping its length, unless it is locked.
// Nodes never reached are `cycle` conflicts when on a cycle and `blocked_by_cycle` when
// only after one; an edge into the root also means a cycle through it.
func planReschedule(nodes []rescheduleNode, edges [][2]int, start, due pgtype.Date) ReschedulePlan {
	plan := ReschedulePlan{Changes: []RescheduleChange{}, Conflicts: []RescheduleConflict{}}
	succ, preds, indegree := make([][]int, len(nodes)), make([][]int, len(nodes)), make([]int, len(nodes))
	for _, e := range edges {
		succ[e[0]] = append(succ[e[0]], e[1])
		preds[e[1]] = append(preds[e[1]], e[0])
		indegree[e[1]]++
	}
	dates := make([][2]pgtype.Date, len(nodes))
	for i, n := range nodes {
		dates[i] = [2]pgtype.Date{n.Start, n.Due}
	}
	conflict := func(i int, reason string) {
		plan.Conflicts = append(plan.Conflicts, RescheduleConflict{Issue: nodes[i].Issue, Reason: reason})
	}
	move := func(i int, start, due pgtype.Date) {
		n := nodes[i]
		dates[i] = [2]pgtype.Date{start, due}
		plan.Changes = append(plan.Changes, RescheduleChange{Issue: n.Issue, Version: n.Version, OldStart: n.Start, OldDue: n.Due, Start: start, Due: due})
	}
	root := nodes[0]
	if root.Start != start || root.Due != due {
		move(0, start, due)
	}
	if indegree[0] > 0 {
		conflict(0, "cycle")
	}
	reached := make([]bool, len(nodes))
	for queue := []int{0}; len(queue) > 0; queue = queue[1:] {
		u := queue[0]
		reached[u] = true
		if u != 0 {
			var bound pgtype.Date
			for _, p := range preds[u] {
				if d := dates[p][1]; d.Valid && (!bound.Valid || d.Time.After(bound.Time)) {
					bound = d
				}
			}
			n := nodes[u]
			first := n.Start
			if !first.Valid {
				first = n.Due
			}
			if bound.Valid && (!first.Valid || !first.Time.After(bound.Time)) {
				switch {
				case n.Issue.ProjectId != root.Issue.ProjectId:
					conflict(u, "other_project")
				case n.Closed:
					conflict(u, "closed")
				case !n.Start.Valid || !n.Due.Valid:
					conflict(u, "no_dates")
				default:
					newStart := bound.Time.AddDate(0, 0, 1)
					move(u, dateArg(newStart), dateArg(n.Due.Time.Add(newStart.Sub(n.Start.Time))))
				}
			}
		}
		for _, v := range succ[u] {
			if v == 0 {
				continue
			}
			if indegree[v]--; indegree[v] == 0 {
				queue = append(queue, v)
			}
		}
	}
	for i := range nodes {
		if !reached[i] {
			if onCycle(succ, i) {
				conflict(i, "cycle")
			} else {
				conflict(i, "blocked_by_cycle")
			}
		}
	}
	return plan
}

// onCycle reports whether node i can reach itself.
func onCycle(succ [][]int, i int) bool {
	seen := make([]bool, len(succ))
	stack := append([]int(nil), succ[i]...)
	for len(stack) > 0 {
		u := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		if u == i {
			return true
		}
		if !seen[u] {
			seen[u] = true
			stack = append(stack, succ[u]...)
		}
	}
	return false
}

// reschedulePlan authorizes an edit of the issue, applies the requested dates (nil keeps
// the current one) and plans its readable blocks successors breadth-first.
func (m issueMutation) reschedulePlan(ctx context.Context, id uuid.UUID, start, due *pgtype.Date) (ReschedulePlan, sqlcdb.Issue, error) {
	row, p, err := getReadableIssue(ctx, m.q, m.actor, m.workspace, id, m.policy)
	if err != nil {
		return ReschedulePlan{}, row, err
	}
	if !p.Policy.CanMutateIssues() {
		return ReschedulePlan{}, row, ErrForbidden
	}
	target := row
	if err := applyIssueChanges(&target, IssueChanges{StartDate: start, DueDate: due}); err != nil {
		return ReschedulePlan{}, row, err
	}
	projects, prefixes, err := issueProjects(ctx, m.q, m.actor, m.workspace, m.policy, nil, false)
	if err != nil {
		return ReschedulePlan{}, row, err
	}
	index := map[uuid.UUID]int{id: 0}
	ids := []uuid.UUID{id}
	var edges [][2]int
	for frontier := ids; len(frontier) > 0; {
		rows, err := m.q.tx.Query(ctx, `SELECT r.from_issue_id, r.to_issue_id FROM issue_relations r
			JOIN issues i ON (i.workspace_id, i.id) = (r.workspace_id, r.to_issue_id)
			WHERE r.workspace_id = $1 AND r.kind = 'blocks' AND r.removed_at IS NULL AND r.from_issue_id = ANY($2)
			AND i.deleted_at IS NULL AND i.project_id = ANY($3) ORDER BY r.from_issue_id, r.to_issue_id`, m.workspace, frontier, projects)
		if err != nil {
			return ReschedulePlan{}, row, err
		}
		pairs, err := pgx.CollectRows(rows, pgx.RowToStructByPos[struct{ From, To uuid.UUID }])
		if err != nil {
			return ReschedulePlan{}, row, err
		}
		frontier = nil
		for _, pair := range pairs {
			j, ok := index[pair.To]
			if !ok {
				if len(ids) == rescheduleMaxIssues {
					return ReschedulePlan{}, row, ErrRescheduleTooLarge
				}
				j = len(ids)
				index[pair.To] = j
				ids = append(ids, pair.To)
				frontier = append(frontier, pair.To)
			}
			edges = append(edges, [2]int{index[pair.From], j})
		}
	}
	rows, err := m.scheduleRows(ctx, `WHERE i.workspace_id = $1 AND i.id = ANY($2)`, m.workspace, ids)
	if err != nil {
		return ReschedulePlan{}, row, err
	}
	nodes := make([]rescheduleNode, len(ids))
	for _, r := range rows {
		nodes[index[r.ID]] = rescheduleNode{Issue: relatedIssue(r.ID, r.ProjectID, prefixes[r.ProjectID], r.Title, r.Number),
			Version: r.Version, Start: r.StartDate, Due: r.DueDate, Closed: r.Category == "done" || r.Category == "canceled"}
	}
	return planReschedule(nodes, edges, target.StartDate, target.DueDate), target, nil
}

func planDigest(plan ReschedulePlan) ([]byte, error) {
	raw, err := json.Marshal(plan)
	sum := sha256.Sum256(raw)
	return sum[:], err
}

// PreviewReschedule plans the change and stores it for the caller for 10 minutes. Only
// the token's SHA-256 is stored.
func (s *Service) PreviewReschedule(ctx context.Context, actor, workspace, id uuid.UUID, start, due *pgtype.Date) (ReschedulePreview, error) {
	var out ReschedulePreview
	if start == nil && due == nil {
		return out, IssueFieldError{Field: "body", Code: "empty_patch"}
	}
	secret := make([]byte, 32)
	if _, err := rand.Read(secret); err != nil {
		return out, err
	}
	out.Token = base64.RawURLEncoding.EncodeToString(secret)
	hash := sha256.Sum256([]byte(out.Token))
	err := s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		m := issueMutation{q: q, workspace: workspace, actor: actor, policy: current.policy()}
		plan, target, err := m.reschedulePlan(ctx, id, start, due)
		if err != nil {
			return err
		}
		out.ReschedulePlan = plan
		digest, err := planDigest(plan)
		if err != nil {
			return err
		}
		if _, err := q.tx.Exec(ctx, `DELETE FROM reschedule_plans WHERE workspace_id = $1 AND expires_at < now()`, workspace); err != nil {
			return err
		}
		if err := q.tx.QueryRow(ctx, `INSERT INTO reschedule_plans (workspace_id, token_hash, actor_id, issue_id, start_date, due_date, plan_digest, expires_at)
			VALUES ($1, $2, $3, $4, $5, $6, $7, now() + interval '10 minutes') RETURNING expires_at`,
			workspace, hash[:], actor, id, target.StartDate, target.DueDate, digest).Scan(&out.ExpiresAt); err != nil {
			return err
		}
		// At most rescheduleMaxPlans live plans per caller in the workspace; the oldest go.
		_, err = q.tx.Exec(ctx, `DELETE FROM reschedule_plans WHERE workspace_id = $1 AND token_hash IN (SELECT token_hash FROM reschedule_plans
			WHERE workspace_id = $1 AND actor_id = $2 ORDER BY expires_at DESC OFFSET $3)`, workspace, actor, rescheduleMaxPlans)
		return err
	})
	return out, err
}

// ApplyReschedule consumes the caller's plan, recomputes it under the workspace write
// lock and, if nothing changed, updates every planned issue through the ordinary issue
// update in this one transaction.
func (s *Service) ApplyReschedule(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta, token string) ([]Issue, error) {
	hash := sha256.Sum256([]byte(token))
	out := []Issue{}
	err := s.inWorkspace(ctx, actor, workspace, true, getWorkspace, func(q *tenantTx, current Workspace) error {
		var owner, issue uuid.UUID
		var start, due pgtype.Date
		var digest []byte
		var live bool
		err := q.tx.QueryRow(ctx, `DELETE FROM reschedule_plans WHERE workspace_id = $1 AND token_hash = $2
			RETURNING actor_id, issue_id, start_date, due_date, plan_digest, expires_at > now()`, workspace, hash[:]).
			Scan(&owner, &issue, &start, &due, &digest, &live)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrReschedulePlan
		} else if err != nil {
			return err
		}
		if owner != actor {
			return ErrForbidden
		}
		if !live || issue != id {
			return ErrReschedulePlan
		}
		m := issueMutation{q: q, workspace: workspace, actor: actor, policy: current.policy()}
		plan, _, err := m.reschedulePlan(ctx, id, &start, &due)
		if err != nil {
			return err
		}
		if now, err := planDigest(plan); err != nil {
			return err
		} else if !bytes.Equal(now, digest) {
			return ErrReschedulePlanStale
		}
		for _, c := range plan.Changes {
			tag := `"` + strconv.FormatInt(c.Version, 10) + `"`
			changes := IssueChanges{StartDate: &c.Start, DueDate: &c.Due}
			updated, err := issueMutationIn(ctx, q, current, actor, workspace, meta, "issue.updated", "", false, [32]byte{}, activityChanges(changes), updateIssueChange(ctx, c.Issue.Id, &tag, changes))
			var stale IssueVersionError
			if errors.As(err, &stale) {
				return ErrReschedulePlanStale
			} else if err != nil {
				return err
			}
			out = append(out, updated)
		}
		return nil
	})
	return out, err
}

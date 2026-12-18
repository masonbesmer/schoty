package tenancy

import (
	"context"
	"errors"
	"fmt"
	"time"
	_ "time/tzdata" // rules name IANA zones; the runtime image has no zoneinfo

	"schoty/internal/api"
	"schoty/internal/db"
	"schoty/internal/db/sqlcdb"
	"schoty/internal/recurrence"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"
)

// Missed occurrences kept for catch-up, and issues one catch-up may create (ADR 0035).
const (
	recurrenceSkipLimit    = 100
	recurrenceCatchUpLimit = 20
)

var ErrRecurrenceState = errors.New("recurrence: incompatible state")

type RecurrencePage struct {
	Items      []Recurrence
	NextCursor *string
}

// Recurrence is a rule with the number of skipped occurrences catch-up can still create.
type Recurrence struct {
	sqlcdb.RecurrenceRule
	Skipped int64
}

type OccurrencePage struct {
	Items      []sqlcdb.RecurrenceOccurrence
	NextCursor *string
}

var weekdays = map[api.Weekday]time.Weekday{"SU": time.Sunday, "MO": time.Monday, "TU": time.Tuesday, "WE": time.Wednesday,
	"TH": time.Thursday, "FR": time.Friday, "SA": time.Saturday}

// WeekdayName is the RFC 5545 name of a stored weekday.
func WeekdayName(d int16) api.Weekday {
	for name, day := range weekdays {
		if int16(day) == d {
			return name
		}
	}
	return ""
}

func ruleOf(row sqlcdb.RecurrenceRule) (recurrence.Rule, error) {
	loc, err := time.LoadLocation(row.TimeZone)
	if err != nil {
		return recurrence.Rule{}, err
	}
	r := recurrence.Rule{Freq: recurrence.Freq(row.Frequency), Interval: int(row.IntervalCount), Start: row.StartDate.Time,
		Hour: int(row.LocalTime.Microseconds / 3_600_000_000), Minute: int(row.LocalTime.Microseconds / 60_000_000 % 60), Location: loc}
	for _, d := range row.ByDay {
		r.ByDay = append(r.ByDay, time.Weekday(d))
	}
	for _, d := range row.ByMonthDay {
		r.ByMonthDay = append(r.ByMonthDay, int(d))
	}
	return recurrence.New(r)
}

// upcoming is the first occurrence after now.
func upcoming(r recurrence.Rule, now time.Time) (pgtype.Date, *time.Time) {
	local := now.In(r.Location)
	d, ok := r.Next(recurrence.Day(local.Year(), local.Month(), local.Day()))
	for ok && !r.At(d).After(now) {
		d, ok = r.Next(d.AddDate(0, 0, 1))
	}
	at := r.At(d)
	return pgtype.Date{Time: d, Valid: true}, &at
}

type ruleValues struct {
	sqlcdb.CreateRecurrenceParams
	rule recurrence.Rule
}

func (m issueMutation) recurrenceValues(ctx context.Context, project uuid.UUID, in api.RecurrenceInput) (ruleValues, error) {
	v := ruleValues{CreateRecurrenceParams: sqlcdb.CreateRecurrenceParams{WorkspaceID: m.workspace, ProjectID: project, TemplateID: in.TemplateId,
		OwnerID: m.actor, Frequency: string(in.Frequency), IntervalCount: 1, ByDay: []int16{}, ByMonthDay: []int16{}, TimeZone: in.TimeZone,
		StartDate: pgtype.Date{Time: in.StartDate.Time, Valid: true}}}
	if _, err := m.template(ctx, project, in.TemplateId, false); errors.Is(err, ErrNotFound) {
		return v, IssueFieldError{Field: "templateId", Code: "unknown_template"}
	} else if err != nil {
		return v, err
	}
	if in.Interval != nil {
		v.IntervalCount = *in.Interval
	}
	for _, d := range ptrSlice(in.ByDay) {
		day, ok := weekdays[d]
		if !ok {
			return v, IssueFieldError{Field: "byDay", Code: "invalid_rule"}
		}
		v.ByDay = append(v.ByDay, int16(day))
	}
	for _, d := range ptrSlice(in.ByMonthDay) {
		v.ByMonthDay = append(v.ByMonthDay, int16(d))
	}
	var hour, minute int
	if _, err := fmt.Sscanf(in.Time, "%02d:%02d", &hour, &minute); err != nil || len(in.Time) != 5 {
		return v, IssueFieldError{Field: "time", Code: "invalid_time"}
	}
	v.LocalTime = pgtype.Time{Microseconds: int64(hour*60+minute) * 60_000_000, Valid: true}
	if in.TimeZone == "Local" || len(in.TimeZone) > 64 {
		return v, IssueFieldError{Field: "timeZone", Code: "invalid_time_zone"}
	}
	if _, err := time.LoadLocation(in.TimeZone); err != nil {
		return v, IssueFieldError{Field: "timeZone", Code: "invalid_time_zone"}
	}
	if in.StartDate.Year() < 2000 || in.StartDate.Year() > 9999 {
		return v, IssueFieldError{Field: "startDate", Code: "invalid_date"}
	}
	rule, err := ruleOf(sqlcdb.RecurrenceRule{Frequency: v.Frequency, IntervalCount: v.IntervalCount, ByDay: v.ByDay,
		ByMonthDay: v.ByMonthDay, StartDate: v.StartDate, LocalTime: v.LocalTime, TimeZone: v.TimeZone})
	if err != nil {
		return v, IssueFieldError{Field: "frequency", Code: "invalid_rule"}
	}
	v.rule = rule
	v.NextDate, v.NextAt = upcoming(rule, time.Now())
	return v, nil
}

func ptrSlice[T any](p *[]T) []T {
	if p == nil {
		return nil
	}
	return *p
}

func (m issueMutation) recurrence(ctx context.Context, project, id uuid.UUID, lock bool) (sqlcdb.RecurrenceRule, error) {
	var row sqlcdb.RecurrenceRule
	var err error
	if lock {
		row, err = m.q.LockRecurrence(ctx, sqlcdb.LockRecurrenceParams{WorkspaceID: m.workspace, ID: id})
	} else {
		row, err = m.q.GetRecurrence(ctx, sqlcdb.GetRecurrenceParams{WorkspaceID: m.workspace, ID: id})
	}
	if errors.Is(err, pgx.ErrNoRows) || err == nil && row.ProjectID != project {
		return row, ErrNotFound
	}
	return row, err
}

func (m issueMutation) withSkipped(ctx context.Context, row sqlcdb.RecurrenceRule) (Recurrence, error) {
	n, err := m.q.CountSkippedOccurrences(ctx, sqlcdb.CountSkippedOccurrencesParams{WorkspaceID: m.workspace, RuleID: row.ID})
	return Recurrence{RecurrenceRule: row, Skipped: n}, err
}

// inRecurrence authorizes the caller for the project (manage or read) and runs fn.
func (s *Service) inRecurrence(ctx context.Context, actor, workspace, project uuid.UUID, manage bool, fn func(issueMutation, Project) error) error {
	return s.inWorkspace(ctx, actor, workspace, manage, getWorkspace, func(q *tenantTx, current Workspace) error {
		m := issueMutation{q: q, actor: actor, workspace: workspace, policy: current.policy()}
		read := m.readTemplateProject
		if manage {
			read = func(ctx context.Context, id uuid.UUID) (Project, error) { return m.templateProject(ctx, id, true) }
		}
		p, err := read(ctx, project)
		if err != nil {
			return err
		}
		return fn(m, p)
	})
}

func (s *Service) ListRecurrences(ctx context.Context, actor, workspace, project uuid.UUID, cursor *string, limit int32) (RecurrencePage, error) {
	after, err := pageStart(cursor, limit)
	if err != nil {
		return RecurrencePage{}, err
	}
	page := RecurrencePage{Items: []Recurrence{}}
	err = s.inRecurrence(ctx, actor, workspace, project, false, func(m issueMutation, _ Project) error {
		rows, err := m.q.ListRecurrences(ctx, sqlcdb.ListRecurrencesParams{WorkspaceID: workspace, ProjectID: project, AfterID: after, PageSize: limit + 1})
		if err != nil {
			return err
		}
		if len(rows) > int(limit) {
			rows = rows[:limit]
			page.NextCursor = encodeCursor(rows[limit-1].ID)
		}
		for _, row := range rows {
			item, err := m.withSkipped(ctx, row)
			if err != nil {
				return err
			}
			page.Items = append(page.Items, item)
		}
		return nil
	})
	return page, err
}

func (s *Service) GetRecurrence(ctx context.Context, actor, workspace, project, id uuid.UUID) (Recurrence, error) {
	var out Recurrence
	err := s.inRecurrence(ctx, actor, workspace, project, false, func(m issueMutation, _ Project) error {
		row, err := m.recurrence(ctx, project, id, false)
		if err != nil {
			return err
		}
		out, err = m.withSkipped(ctx, row)
		return err
	})
	return out, err
}

func (s *Service) CreateRecurrence(ctx context.Context, actor, workspace, project uuid.UUID, meta AuditMeta, in api.RecurrenceInput) (Recurrence, error) {
	var out Recurrence
	err := s.inRecurrence(ctx, actor, workspace, project, true, func(m issueMutation, p Project) error {
		v, err := m.recurrenceValues(ctx, project, in)
		if err != nil {
			return err
		}
		row, err := m.q.CreateRecurrence(ctx, v.CreateRecurrenceParams)
		if err != nil {
			return err
		}
		out = Recurrence{RecurrenceRule: row}
		return templateEvent(ctx, m.q, actor, meta, workspace, p, "project.recurrence_created")
	})
	return out, err
}

func (s *Service) UpdateRecurrence(ctx context.Context, actor, workspace, project, id uuid.UUID, meta AuditMeta, tag *string, in api.RecurrenceInput) (Recurrence, error) {
	var out Recurrence
	err := s.inRecurrence(ctx, actor, workspace, project, true, func(m issueMutation, p Project) error {
		row, err := m.recurrence(ctx, project, id, true)
		if err != nil {
			return err
		}
		if err := checkVersion(tag, row.Version); err != nil {
			return err
		}
		v, err := m.recurrenceValues(ctx, project, in)
		if err != nil {
			return err
		}
		row, err = m.q.UpdateRecurrence(ctx, sqlcdb.UpdateRecurrenceParams{WorkspaceID: workspace, ID: id, TemplateID: v.TemplateID, OwnerID: actor,
			Frequency: v.Frequency, IntervalCount: v.IntervalCount, ByDay: v.ByDay, ByMonthDay: v.ByMonthDay, StartDate: v.StartDate,
			LocalTime: v.LocalTime, TimeZone: v.TimeZone, NextDate: v.NextDate, NextAt: v.NextAt})
		if err != nil {
			return err
		}
		if out, err = m.withSkipped(ctx, row); err != nil {
			return err
		}
		return templateEvent(ctx, m.q, actor, meta, workspace, p, "project.recurrence_updated")
	})
	return out, err
}

func (s *Service) DeleteRecurrence(ctx context.Context, actor, workspace, project, id uuid.UUID, meta AuditMeta, tag *string) error {
	return s.inRecurrence(ctx, actor, workspace, project, true, func(m issueMutation, p Project) error {
		row, err := m.recurrence(ctx, project, id, true)
		if err != nil {
			return err
		}
		if err := checkVersion(tag, row.Version); err != nil {
			return err
		}
		if err := m.q.DeleteRecurrence(ctx, sqlcdb.DeleteRecurrenceParams{WorkspaceID: workspace, ID: id}); err != nil {
			return err
		}
		return templateEvent(ctx, m.q, actor, meta, workspace, p, "project.recurrence_deleted")
	})
}

// SetRecurrenceState pauses a rule, or resumes it from the next occurrence after now with
// the caller as owner.
func (s *Service) SetRecurrenceState(ctx context.Context, actor, workspace, project, id uuid.UUID, meta AuditMeta, tag *string, state api.RecurrenceState) (Recurrence, error) {
	var out Recurrence
	err := s.inRecurrence(ctx, actor, workspace, project, true, func(m issueMutation, p Project) error {
		row, err := m.recurrence(ctx, project, id, true)
		if err != nil {
			return err
		}
		if err := checkVersion(tag, row.Version); err != nil {
			return err
		}
		params := sqlcdb.SetRecurrenceStateParams{WorkspaceID: workspace, ID: id, State: string(state), OwnerID: row.OwnerID}
		action := "project.recurrence_paused"
		switch {
		case state == "paused" && row.State == "active":
			reason := "manual"
			params.PauseReason = &reason
		case state == "active" && row.State == "paused":
			rule, err := ruleOf(row)
			if err != nil {
				return err
			}
			params.OwnerID = actor
			params.NextDate, params.NextAt = upcoming(rule, time.Now())
			action = "project.recurrence_resumed"
		default:
			return ErrRecurrenceState
		}
		if row, err = m.q.SetRecurrenceState(ctx, params); err != nil {
			return err
		}
		if out, err = m.withSkipped(ctx, row); err != nil {
			return err
		}
		return templateEvent(ctx, m.q, actor, meta, workspace, p, action)
	})
	return out, err
}

func occurrenceKey(rule uuid.UUID, d time.Time) string {
	return "recurrence." + rule.String() + "." + d.Format(time.DateOnly)
}

// createOccurrence creates the issue for one occurrence as the acting user, through the
// normal create path, keyed so it can never run twice.
func createOccurrence(ctx context.Context, q *tenantTx, current Workspace, actor uuid.UUID, meta AuditMeta, row sqlcdb.RecurrenceRule, d time.Time) (Issue, error) {
	input := IssueCreate{ProjectID: row.ProjectID, TemplateID: &row.TemplateID, BaseDate: d}
	key := occurrenceKey(row.ID, d)
	digest, err := issueRequestDigest(key, input)
	if err != nil {
		return Issue{}, err
	}
	return issueMutationIn(ctx, q, current, actor, row.WorkspaceID, meta, "issue.created", key, true, digest, nil, createIssueChange(ctx, input))
}

// CatchUpRecurrence creates issues for up to limit skipped occurrences, oldest first.
func (s *Service) CatchUpRecurrence(ctx context.Context, actor, workspace, project, id uuid.UUID, meta AuditMeta, tag *string, limit int32) (Recurrence, error) {
	if limit < 1 || limit > recurrenceCatchUpLimit {
		return Recurrence{}, IssueFieldError{Field: "limit", Code: "invalid_limit"}
	}
	var out Recurrence
	err := s.inWorkspace(ctx, actor, workspace, true, getWorkspace, func(q *tenantTx, current Workspace) error {
		m := issueMutation{q: q, actor: actor, workspace: workspace, policy: current.policy()}
		p, err := m.templateProject(ctx, project, true)
		if err != nil {
			return err
		}
		row, err := m.recurrence(ctx, project, id, true)
		if err != nil {
			return err
		}
		if err := checkVersion(tag, row.Version); err != nil {
			return err
		}
		rule, err := ruleOf(row)
		if err != nil {
			return err
		}
		skipped, err := q.ListSkippedOccurrences(ctx, sqlcdb.ListSkippedOccurrencesParams{WorkspaceID: workspace, RuleID: id, MaxRows: limit})
		if err != nil {
			return err
		}
		if len(skipped) == 0 {
			return ErrRecurrenceState
		}
		for _, o := range skipped {
			issue, err := createOccurrence(ctx, q, current, actor, meta, row, rule.At(o.OccurrenceDate.Time))
			if err != nil {
				return err
			}
			if err := q.FillSkippedOccurrence(ctx, sqlcdb.FillSkippedOccurrenceParams{WorkspaceID: workspace, RuleID: id,
				OccurrenceDate: o.OccurrenceDate, IssueID: &issue.ID}); err != nil {
				return err
			}
		}
		if row, err = q.TouchRecurrence(ctx, sqlcdb.TouchRecurrenceParams{WorkspaceID: workspace, ID: id}); err != nil {
			return err
		}
		if out, err = m.withSkipped(ctx, row); err != nil {
			return err
		}
		return templateEvent(ctx, q, actor, meta, workspace, p, "project.recurrence_updated")
	})
	return out, err
}

func (s *Service) ListRecurrenceOccurrences(ctx context.Context, actor, workspace, project, id uuid.UUID, cursor *string, limit int32) (OccurrencePage, error) {
	var before pgtype.Date
	if cursor != nil {
		t, err := time.Parse(time.DateOnly, *cursor)
		if err != nil {
			return OccurrencePage{}, ErrInvalidPage
		}
		before = pgtype.Date{Time: t, Valid: true}
	}
	page := OccurrencePage{Items: []sqlcdb.RecurrenceOccurrence{}}
	err := s.inRecurrence(ctx, actor, workspace, project, false, func(m issueMutation, _ Project) error {
		if _, err := m.recurrence(ctx, project, id, false); err != nil {
			return err
		}
		rows, err := m.q.ListOccurrences(ctx, sqlcdb.ListOccurrencesParams{WorkspaceID: workspace, RuleID: id, Before: before, PageSize: limit + 1})
		if err != nil {
			return err
		}
		if len(rows) > int(limit) {
			rows = rows[:limit]
			next := rows[limit-1].OccurrenceDate.Time.Format(time.DateOnly)
			page.NextCursor = &next
		}
		if len(rows) > 0 {
			page.Items = rows
		}
		return nil
	})
	return page, err
}

// --- background job ---

// errPause stops a rule instead of creating anything.
type errPause struct{ reason string }

func (e errPause) Error() string { return "recurrence: pause " + e.reason }

// RunDueRecurrences creates the due occurrences of up to 50 rules.
func (s *Service) RunDueRecurrences(ctx context.Context, now time.Time) error {
	rows, err := s.pool.Query(ctx, `SELECT workspace_id, id FROM due_recurrence_rules($1, 50)`, now)
	if err != nil {
		return err
	}
	type due struct{ workspace, id uuid.UUID }
	list, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (due, error) {
		var d due
		return d, r.Scan(&d.workspace, &d.id)
	})
	if err != nil {
		return err
	}
	var errs []error
	for _, d := range list {
		if err := s.runRecurrence(ctx, d.workspace, d.id, now); err != nil {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}

func (s *Service) runRecurrence(ctx context.Context, workspace, id uuid.UUID, now time.Time) error {
	var owner uuid.UUID
	if err := db.InWorkspaceTx(ctx, s.pool, workspace, func(tx pgx.Tx) error {
		row, err := s.tenantTx(tx).GetRecurrence(ctx, sqlcdb.GetRecurrenceParams{WorkspaceID: workspace, ID: id})
		owner = row.OwnerID
		return err
	}); err != nil {
		return err
	}
	meta := AuditMeta{RequestID: "recurrence-" + id.String()}
	err := s.inWorkspace(ctx, owner, workspace, true, getWorkspace, func(q *tenantTx, current Workspace) error {
		row, err := q.LockRecurrence(ctx, sqlcdb.LockRecurrenceParams{WorkspaceID: workspace, ID: id})
		if err != nil || row.State != "active" || row.OwnerID != owner || row.NextAt == nil || row.NextAt.After(now) {
			return err // changed meanwhile, or another worker ran it
		}
		if current.TwoFactorBlocked() {
			return errPause{"owner_two_factor"} // the policy refuses the owner (ADR 0057)
		}
		rule, err := ruleOf(row)
		if err != nil {
			return err
		}
		m := issueMutation{q: q, actor: owner, workspace: workspace, policy: current.policy()}
		if _, err := m.templateProject(ctx, row.ProjectID, false); errors.Is(err, ErrNotFound) || errors.Is(err, ErrForbidden) {
			return errPause{"owner_lost_access"}
		} else if err != nil {
			return err
		}
		latest, skipped, following, ok := rule.Due(row.NextDate.Time, now, recurrenceSkipLimit)
		if !ok {
			date, at := upcoming(rule, now)
			_, err := q.AdvanceRecurrence(ctx, sqlcdb.AdvanceRecurrenceParams{WorkspaceID: workspace, ID: id, NextDate: date, NextAt: at, LastDate: row.LastDate})
			return err
		}
		issue, err := createOccurrence(ctx, q, current, owner, meta, row, latest)
		var invalid IssueFieldError
		if errors.As(err, &invalid) || errors.Is(err, ErrIssueWorkflow) {
			return errPause{"template_invalid"}
		} else if errors.Is(err, ErrNotFound) || errors.Is(err, ErrForbidden) {
			return errPause{"owner_lost_access"}
		} else if err != nil {
			return err
		}
		for _, d := range skipped {
			if err := q.RecordOccurrence(ctx, sqlcdb.RecordOccurrenceParams{WorkspaceID: workspace, RuleID: id, OccurrenceDate: pgtype.Date{Time: d, Valid: true},
				OccursAt: rule.At(d), State: "skipped"}); err != nil {
				return err
			}
		}
		if err := q.RecordOccurrence(ctx, sqlcdb.RecordOccurrenceParams{WorkspaceID: workspace, RuleID: id, OccurrenceDate: pgtype.Date{Time: latest, Valid: true},
			OccursAt: rule.At(latest), State: "created", IssueID: &issue.ID}); err != nil {
			return err
		}
		next := rule.At(following)
		if _, err := q.AdvanceRecurrence(ctx, sqlcdb.AdvanceRecurrenceParams{WorkspaceID: workspace, ID: id, NextDate: pgtype.Date{Time: following, Valid: true},
			NextAt: &next, LastDate: pgtype.Date{Time: latest, Valid: true}}); err != nil {
			return err
		}
		return recordEvent(ctx, q, owner, meta, workspace, "project.recurrence_updated", "project", row.ProjectID, nil)
	})
	var pause errPause
	switch {
	case errors.As(err, &pause):
	case errors.Is(err, ErrNotFound), errors.Is(err, ErrForbidden):
		// The owner is no longer an active member of the workspace.
		pause = errPause{"owner_lost_access"}
	default:
		return err
	}
	return db.InWorkspaceTx(ctx, s.pool, workspace, func(tx pgx.Tx) error {
		q := s.tenantTx(tx)
		row, err := q.LockRecurrence(ctx, sqlcdb.LockRecurrenceParams{WorkspaceID: workspace, ID: id})
		if err != nil || row.State != "active" || row.OwnerID != owner {
			return err
		}
		if _, err := q.SetRecurrenceState(ctx, sqlcdb.SetRecurrenceStateParams{WorkspaceID: workspace, ID: id, State: "paused",
			PauseReason: &pause.reason, OwnerID: owner}); err != nil {
			return err
		}
		return recordEvent(ctx, q, owner, meta, workspace, "project.recurrence_paused", "project", row.ProjectID, nil)
	})
}

type recurrenceArgs struct{}

func (recurrenceArgs) Kind() string { return "schoty_recurrence" }

type recurrenceWorker struct {
	river.WorkerDefaults[recurrenceArgs]
	s *Service
}

func (*recurrenceWorker) Timeout(*river.Job[recurrenceArgs]) time.Duration { return 5 * time.Minute }

func (w *recurrenceWorker) Work(ctx context.Context, _ *river.Job[recurrenceArgs]) error {
	return w.s.RunDueRecurrences(ctx, time.Now())
}

// RegisterRecurrences adds a one-minute tick that creates due recurring issues.
func (s *Service) RegisterRecurrences(cfg *river.Config) {
	river.AddWorker(cfg.Workers, &recurrenceWorker{s: s})
	cfg.Queues["recurrence"] = river.QueueConfig{MaxWorkers: 1}
	cfg.PeriodicJobs = append(cfg.PeriodicJobs, river.NewPeriodicJob(river.PeriodicInterval(time.Minute), func() (river.JobArgs, *river.InsertOpts) {
		return recurrenceArgs{}, &river.InsertOpts{Queue: "recurrence", MaxAttempts: 1, UniqueOpts: river.UniqueOpts{ByState: []rivertype.JobState{
			rivertype.JobStateAvailable, rivertype.JobStatePending, rivertype.JobStateRunning, rivertype.JobStateRetryable, rivertype.JobStateScheduled}}}
	}, &river.PeriodicJobOpts{RunOnStart: true}))
}

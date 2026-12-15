package backup

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"
)

// Settings are the schedule and retention. Time is HH:MM UTC.
type Settings struct {
	Enabled    bool
	Time       string
	KeepDaily  int
	KeepWeekly int
}

func (s Settings) daily() (Daily, error) {
	t, err := time.Parse("15:04", s.Time)
	if err != nil || t.Format("15:04") != s.Time {
		return Daily{}, ErrInvalidSettings
	}
	return Daily{Hour: t.Hour(), Minute: t.Minute()}, nil
}

// Validate checks ranges the database also enforces.
func (s Settings) Validate() error {
	if _, err := s.daily(); err != nil {
		return err
	}
	if s.KeepDaily < 1 || s.KeepDaily > 1000 || s.KeepWeekly < 1 || s.KeepWeekly > 1000 {
		return ErrInvalidSettings
	}
	return nil
}

var (
	ErrInvalidSettings = errors.New("backup: invalid settings")
	ErrUnavailable     = errors.New("backup: not configured on this server")
	ErrWorkerDown      = errors.New("backup: the backup worker is not running")
	ErrActive          = errors.New("backup: a backup is already queued or running")
)

// Run is one row of backup_runs.
type Run struct {
	ID          uuid.UUID
	Trigger     string
	RequestedBy *uuid.UUID
	State       string
	Archive     *string
	Bytes       *int64
	Tables      *int32
	Attachments *int32
	Error       *string
	CreatedAt   time.Time
	StartedAt   *time.Time
	FinishedAt  *time.Time
}

// Admin reads and changes backup state for instance administrators. Pool is the app role.
// Job runs backups in this process; Worker says `schoty backup-worker` runs them instead
// (ADR 0069). With neither, backups are unavailable and Reason says why.
type Admin struct {
	Pool      *pgxpool.Pool
	Job       *Job
	Worker    bool
	Reason    string
	Target    string
	Encrypted bool
	Defaults  Settings
	Now       func() time.Time
}

// available reports whether backups run, and why not. A worker counts while it was seen
// within staleAfter (WorkerSeen).
func (a *Admin) available(ctx context.Context) (bool, string, error) {
	if a.Job != nil {
		return true, "", nil
	}
	if !a.Worker {
		return false, a.Reason, nil
	}
	// Compared in the database: its clock is the one seen_at was written with.
	var fresh bool
	var seen *time.Time
	err := a.Pool.QueryRow(ctx, `SELECT now() - seen_at <= $1::interval, CASE WHEN isfinite(seen_at) THEN seen_at END
		FROM backup_worker`, staleAfter.String()).Scan(&fresh, &seen)
	const worker = "The backup worker (schoty backup-worker, the Compose backup service)"
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return false, worker + " has not run yet.", nil
	case err != nil:
		return false, "", err
	case fresh:
		return true, "", nil
	case seen == nil:
		return false, worker + " has stopped.", nil
	}
	return false, worker + " has not been seen since " + seen.UTC().Format(time.RFC3339) + ".", nil
}

// requireAvailable refuses with ErrWorkerDown when a configured backup worker is not
// running, and with ErrUnavailable when backups are not configured.
func (a *Admin) requireAvailable(ctx context.Context) error {
	switch ok, _, err := a.available(ctx); {
	case err != nil:
		return err
	case ok:
		return nil
	case a.Worker:
		return ErrWorkerDown
	}
	return ErrUnavailable
}

// WorkerSeen records that a backup worker is running. q must be the owner role.
func WorkerSeen(ctx context.Context, q querier) error {
	_, err := q.Exec(ctx, `INSERT INTO backup_worker (seen_at) VALUES (now())
		ON CONFLICT (singleton) DO UPDATE SET seen_at = now()`)
	return err
}

// WorkerStopped records a clean stop, so the admin page says so at once.
func WorkerStopped(ctx context.Context, q querier) error {
	_, err := q.Exec(ctx, `UPDATE backup_worker SET seen_at = '-infinity'`)
	return err
}

func (a *Admin) now() time.Time {
	if a.Now != nil {
		return a.Now()
	}
	return time.Now()
}

// Status is what the admin page shows.
type Status struct {
	Available    bool
	Reason       string
	Target       string
	Encrypted    bool
	Settings     Settings
	FromDefaults bool
	NextRunAt    *time.Time
	LastSuccess  *Run
	Runs         []Run
}

type querier interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
	QueryRow(context.Context, string, ...any) pgx.Row
	Exec(context.Context, string, ...any) (pgconn.CommandTag, error)
}

func settings(ctx context.Context, q querier, defaults Settings) (Settings, bool, error) {
	var enabled *bool
	var at *string
	var daily, weekly *int
	err := q.QueryRow(ctx, `SELECT backup_enabled, backup_time, backup_keep_daily, backup_keep_weekly FROM instance_settings`).
		Scan(&enabled, &at, &daily, &weekly)
	if err != nil {
		return Settings{}, false, err
	}
	if enabled == nil {
		return defaults, true, nil
	}
	return Settings{Enabled: *enabled, Time: *at, KeepDaily: *daily, KeepWeekly: *weekly}, false, nil
}

const runColumns = `id, trigger, requested_by, state, archive, bytes, tables, attachments, error, created_at, started_at, finished_at`

func scanRuns(rows pgx.Rows) ([]Run, error) {
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (Run, error) {
		var x Run
		err := r.Scan(&x.ID, &x.Trigger, &x.RequestedBy, &x.State, &x.Archive, &x.Bytes, &x.Tables, &x.Attachments,
			&x.Error, &x.CreatedAt, &x.StartedAt, &x.FinishedAt)
		return x, err
	})
}

// Status returns settings, the next scheduled time, and the 20 most recent runs.
func (a *Admin) Status(ctx context.Context) (Status, error) {
	s, def, err := settings(ctx, a.Pool, a.Defaults)
	if err != nil {
		return Status{}, err
	}
	ok, reason, err := a.available(ctx)
	if err != nil {
		return Status{}, err
	}
	st := Status{Available: ok, Reason: reason, Target: a.Target, Encrypted: a.Encrypted, Settings: s, FromDefaults: def}
	rows, err := a.Pool.Query(ctx, `SELECT `+runColumns+` FROM backup_runs ORDER BY created_at DESC LIMIT 20`)
	if err != nil {
		return Status{}, err
	}
	if st.Runs, err = scanRuns(rows); err != nil {
		return Status{}, err
	}
	rows, err = a.Pool.Query(ctx, `SELECT `+runColumns+` FROM backup_runs WHERE state = 'succeeded' AND error IS NULL ORDER BY finished_at DESC LIMIT 1`)
	if err != nil {
		return Status{}, err
	}
	last, err := scanRuns(rows)
	if err != nil {
		return Status{}, err
	}
	if len(last) == 1 {
		st.LastSuccess = &last[0]
	}
	if st.Available && s.Enabled {
		d, _ := s.daily()
		next := d.Next(a.now())
		st.NextRunAt = &next
	}
	return st, nil
}

// SetSettings stores admin settings and an audit record in one transaction.
func (a *Admin) SetSettings(ctx context.Context, actor uuid.UUID, requestID string, s Settings) error {
	if err := s.Validate(); err != nil {
		return err
	}
	if s.Enabled {
		if err := a.requireAvailable(ctx); err != nil {
			return err
		}
	}
	return pgx.BeginFunc(ctx, a.Pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE instance_settings SET backup_enabled = $1, backup_time = $2, backup_keep_daily = $3, backup_keep_weekly = $4`,
			s.Enabled, s.Time, s.KeepDaily, s.KeepWeekly); err != nil {
			return err
		}
		return audit(ctx, tx, actor, requestID, "backup.settings_changed", nil, map[string]any{
			"enabled": s.Enabled, "time": s.Time, "keep_daily": s.KeepDaily, "keep_weekly": s.KeepWeekly})
	})
}

// RequestRun queues a manual backup; the scheduler starts it within a minute.
func (a *Admin) RequestRun(ctx context.Context, actor uuid.UUID, requestID string) (Run, error) {
	if err := a.requireAvailable(ctx); err != nil {
		return Run{}, err
	}
	var run Run
	err := pgx.BeginFunc(ctx, a.Pool, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `INSERT INTO backup_runs (trigger, requested_by, state) VALUES ('manual', $1, 'queued')
			ON CONFLICT DO NOTHING RETURNING `+runColumns, actor)
		if err != nil {
			return err
		}
		runs, err := scanRuns(rows)
		if err != nil {
			return err
		}
		if len(runs) == 0 {
			return ErrActive
		}
		run = runs[0]
		id := run.ID.String()
		return audit(ctx, tx, actor, requestID, "backup.requested", &id, nil)
	})
	return run, err
}

func audit(ctx context.Context, tx pgx.Tx, actor uuid.UUID, requestID, action string, runID *string, details map[string]any) error {
	if details == nil {
		details = map[string]any{}
	}
	var target *string
	if runID != nil {
		target = new(string)
		*target = "backup_run"
	}
	var rid *string
	if requestID != "" {
		rid = &requestID
	}
	_, err := tx.Exec(ctx, `INSERT INTO audit_events (actor_user_id, action, target_type, target_id, request_id, details)
		VALUES ($1, $2, $3, $4, $5, $6)`, actor, action, target, runID, rid, details)
	return err
}

// --- scheduler ---

const (
	tickInterval = time.Minute
	// A running backup refreshes heartbeat_at this often; a row silent for staleAfter
	// belongs to a stopped server and is marked interrupted.
	heartbeatEvery = 30 * time.Second
	staleAfter     = 3 * time.Minute
	runTimeout     = 6 * time.Hour
)

// Scheduler runs queued manual backups and the daily schedule from a one-minute tick,
// in the server (Register) or in `schoty backup-worker`. Admin.Job must be set. Pool may
// be any role with access to backup_runs and instance_settings; the claim is
// transactional, so several schedulers on one database never run the same row.
//
// Worker (the backup worker; Admin.Pool is then the owner role) records the claimed run in
// backup_worker, which the app role cannot write, and treats any other `running` row as
// stale: the app role can write backup_runs, and a row it keeps "running" would otherwise
// block every backup.
type Scheduler struct {
	Admin  *Admin
	Worker bool
}

// Tick marks stale runs interrupted, claims a queued run or a due scheduled one, and runs
// it within runTimeout. A running row whose heartbeat is in the future did not come from a
// scheduler (which writes now()) and is stale too.
func (s *Scheduler) Tick(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, runTimeout)
	defer cancel()
	a := s.Admin
	if _, err := a.Pool.Exec(ctx, `UPDATE backup_runs SET state = 'interrupted', finished_at = now(),
		error = 'The server stopped while this backup was running.'
		WHERE state = 'running' AND (heartbeat_at < now() - $1::interval OR heartbeat_at > now() + interval '1 minute'
		  OR ($2 AND id IS DISTINCT FROM (SELECT run_id FROM backup_worker)))`,
		staleAfter.String(), s.Worker); err != nil {
		return err
	}
	run, err := s.claim(ctx)
	if err != nil || run == nil {
		return err
	}
	set, _, err := settings(ctx, a.Pool, a.Defaults)
	if err != nil {
		return s.finish(ctx, *run, "", nil, err)
	}
	job := *a.Job
	job.KeepDaily, job.KeepWeekly = set.KeepDaily, set.KeepWeekly

	hbCtx, stop := context.WithCancel(ctx)
	defer stop()
	go func() {
		t := time.NewTicker(heartbeatEvery)
		defer t.Stop()
		for {
			select {
			case <-hbCtx.Done():
				return
			case <-t.C:
				_, _ = a.Pool.Exec(hbCtx, `UPDATE backup_runs SET heartbeat_at = now() WHERE id = $1`, run.ID)
			}
		}
	}()
	name, res, runErr := job.Run(ctx)
	stop()
	if runErr != nil {
		a.Job.Log.Error("backup failed", "run", run.ID, "trigger", run.Trigger, "err", runErr)
	}
	// Recorded even after SIGTERM, but bounded: the app role can lock backup_runs.
	fctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), time.Minute)
	defer cancel()
	return s.finish(fctx, *run, name, res, runErr)
}

func (s *Scheduler) claim(ctx context.Context) (*Run, error) {
	a := s.Admin
	var claimed *Run
	err := pgx.BeginFunc(ctx, a.Pool, func(tx pgx.Tx) error {
		if err := s.claimRows(ctx, tx, &claimed); err != nil || claimed == nil || !s.Worker {
			return err
		}
		_, err := tx.Exec(ctx, `INSERT INTO backup_worker (seen_at, run_id) VALUES (now(), $1)
			ON CONFLICT (singleton) DO UPDATE SET run_id = $1`, claimed.ID)
		return err
	})
	return claimed, err
}

func (s *Scheduler) claimRows(ctx context.Context, tx pgx.Tx, claimed **Run) error {
	a := s.Admin
	rows, err := tx.Query(ctx, `UPDATE backup_runs SET state = 'running', started_at = now(), heartbeat_at = now()
			WHERE state = 'queued' RETURNING `+runColumns)
	if err != nil {
		return err
	}
	runs, err := scanRuns(rows)
	if err != nil || len(runs) > 0 {
		if len(runs) > 0 {
			*claimed = &runs[0]
		}
		return err
	}
	set, _, err := settings(ctx, tx, a.Defaults)
	if err != nil || !set.Enabled {
		return err
	}
	// No scheduled backup before setup is completed (ADR 0100): a new installation, or a
	// restore target waiting for its restore, holds nothing worth an archive yet.
	var setUp bool
	if err := tx.QueryRow(ctx, `SELECT setup_completed_at IS NOT NULL FROM instance_settings`).Scan(&setUp); err != nil || !setUp {
		return err
	}
	d, err := set.daily()
	if err != nil {
		return err
	}
	// The latest scheduled moment at or before now; a missed slot (server down)
	// runs on the next tick. Up to three attempts per slot, 15 minutes apart. A run whose
	// archive is not in the target (restored from another installation's archive, or
	// deleted by hand) does not fill the slot, and a run the restore closed is not an
	// attempt, so a restored installation takes its own backup of the day within a minute
	// (A12-2, ADR 0116).
	slot := d.Next(a.now()).AddDate(0, 0, -1)
	var done, failed int
	var lastFail *time.Time
	if err := tx.QueryRow(ctx, `SELECT count(*) FILTER (WHERE state NOT IN ('failed', 'interrupted') AND error IS DISTINCT FROM $2),
			count(*) FILTER (WHERE state IN ('failed', 'interrupted') AND error IS DISTINCT FROM $3),
			max(finished_at) FILTER (WHERE state IN ('failed', 'interrupted') AND error IS DISTINCT FROM $3)
			FROM backup_runs WHERE trigger = 'scheduled' AND created_at >= $1`, slot, archiveMissing, restoredActive).Scan(&done, &failed, &lastFail); err != nil {
		return err
	}
	if done > 0 || failed >= 3 || (lastFail != nil && a.now().Sub(*lastFail) < 15*time.Minute) {
		return nil
	}
	rows, err = tx.Query(ctx, `INSERT INTO backup_runs (trigger, state, created_at, started_at, heartbeat_at)
			VALUES ('scheduled', 'running', $1, $1, now()) ON CONFLICT DO NOTHING RETURNING `+runColumns, a.now())
	if err != nil {
		return err
	}
	if runs, err = scanRuns(rows); err == nil && len(runs) > 0 {
		*claimed = &runs[0]
	}
	return err
}

func (s *Scheduler) finish(ctx context.Context, run Run, name string, res *Result, runErr error) error {
	state, msg := "succeeded", (*string)(nil)
	if runErr != nil {
		state = "failed"
		m := runErr.Error()
		if len(m) > 1000 {
			m = m[:1000]
		}
		msg = &m
	}
	var archive *string
	var bytes *int64
	var tables, files *int32
	if name != "" {
		archive = &name
	}
	if res != nil {
		b, t, f := res.Bytes, int32(len(res.Manifest.Tables)), int32(len(res.Manifest.Files))
		bytes, tables, files = &b, &t, &f
	}
	if _, err := s.Admin.Pool.Exec(ctx, `UPDATE backup_runs SET state = $2, archive = $3, bytes = $4, tables = $5, attachments = $6,
		error = $7, finished_at = now() WHERE id = $1`, run.ID, state, archive, bytes, tables, files, msg); err != nil || !s.Worker {
		return err
	}
	_, err := s.Admin.Pool.Exec(ctx, `UPDATE backup_worker SET run_id = NULL WHERE run_id = $1`, run.ID)
	return err
}

type tickArgs struct{}

func (tickArgs) Kind() string { return "schoty_backup_tick" }

type tickWorker struct {
	river.WorkerDefaults[tickArgs]
	s *Scheduler
}

func (*tickWorker) Timeout(*river.Job[tickArgs]) time.Duration { return runTimeout }

func (w *tickWorker) Work(ctx context.Context, _ *river.Job[tickArgs]) error {
	return w.s.Tick(ctx)
}

const queueName = "backup"

// Register adds the one-minute tick. Only the elected leader enqueues periodic jobs,
// the queue runs one at a time, and a tick is not enqueued while another is pending.
func (s *Scheduler) Register(cfg *river.Config) {
	river.AddWorker(cfg.Workers, &tickWorker{s: s})
	cfg.Queues[queueName] = river.QueueConfig{MaxWorkers: 1}
	cfg.PeriodicJobs = append(cfg.PeriodicJobs, river.NewPeriodicJob(river.PeriodicInterval(tickInterval), func() (river.JobArgs, *river.InsertOpts) {
		return tickArgs{}, &river.InsertOpts{Queue: queueName, MaxAttempts: 1, UniqueOpts: river.UniqueOpts{ByState: []rivertype.JobState{
			rivertype.JobStateAvailable, rivertype.JobStatePending, rivertype.JobStateRunning, rivertype.JobStateRetryable, rivertype.JobStateScheduled}}}
	}, &river.PeriodicJobOpts{RunOnStart: true}))
}

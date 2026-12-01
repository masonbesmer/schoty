package backup

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"log/slog"
	"slices"
	"time"

	"github.com/riverqueue/river"
)

// Job publishes an archive to a store, re-reads it, and only then applies retention.
type Job struct {
	Source     Source
	Store      Store
	KeepDaily  int
	KeepWeekly int
	Log        *slog.Logger
	Now        func() time.Time
}

func (j *Job) now() time.Time {
	if j.Now != nil {
		return j.Now()
	}
	return time.Now()
}

// Run creates and publishes one archive and returns its name.
func (j *Job) Run(ctx context.Context) (string, *Result, error) {
	started := j.now()
	name := ArchiveName(started, len(j.Source.Recipients) > 0)
	var res *Result
	err := j.Store.Put(ctx, name, func(w io.Writer) error {
		var err error
		res, err = Create(ctx, j.Source, w)
		return err
	})
	if err != nil {
		return "", nil, fmt.Errorf("create %s: %w", name, err)
	}
	if err := j.checkPublished(ctx, name, res); err != nil {
		return name, res, err
	}
	j.Log.Info("backup published", "archive", name, "bytes", res.Bytes, "tables", len(res.Manifest.Tables),
		"attachments", len(res.Manifest.Files), "seconds", int(j.now().Sub(started).Seconds()))
	names, err := j.Store.List(ctx)
	if err != nil {
		return name, res, fmt.Errorf("list for retention: %w", err)
	}
	for _, old := range prune(names, name, j.KeepDaily, j.KeepWeekly) {
		if err := j.Store.Delete(ctx, old); err != nil {
			return name, res, fmt.Errorf("retention delete %s: %w", old, err)
		}
		j.Log.Info("backup pruned", "archive", old)
	}
	return name, res, nil
}

// checkPublished reads the stored object back; retention never runs on an archive
// that does not match what was written.
func (j *Job) checkPublished(ctx context.Context, name string, res *Result) error {
	r, err := j.Store.Open(ctx, name)
	if err != nil {
		return fmt.Errorf("re-read %s: %w", name, err)
	}
	defer r.Close()
	h := sha256.New()
	n, err := io.Copy(h, r)
	if err != nil {
		return fmt.Errorf("re-read %s: %w", name, err)
	}
	if n != res.Bytes || hex.EncodeToString(h.Sum(nil)) != res.SHA256 {
		return fmt.Errorf("published %s does not match the written archive", name)
	}
	return nil
}

// prune keeps the newest archive of each of the last keepDaily days and of each of the
// last keepWeekly ISO weeks, plus current (just verified). Unrecognized names are kept.
func prune(names []string, current string, keepDaily, keepWeekly int) []string {
	type archive struct {
		name string
		at   time.Time
	}
	var all []archive
	for _, n := range names {
		if t, ok := archiveTime(n); ok {
			all = append(all, archive{n, t})
		}
	}
	slices.SortFunc(all, func(a, b archive) int { return b.at.Compare(a.at) })
	keep := map[string]bool{current: true}
	days, weeks := map[string]bool{}, map[string]bool{}
	for _, a := range all {
		day := a.at.Format("2006-01-02")
		y, w := a.at.ISOWeek()
		week := fmt.Sprint(y, "-", w)
		if !days[day] && len(days) < keepDaily {
			days[day] = true
			keep[a.name] = true
		}
		if !weeks[week] && len(weeks) < keepWeekly {
			weeks[week] = true
			keep[a.name] = true
		}
	}
	var drop []string
	for _, a := range all {
		if !keep[a.name] {
			drop = append(drop, a.name)
		}
	}
	return drop
}

// Daily fires once a day at Hour:Minute UTC.
type Daily struct{ Hour, Minute int }

func (d Daily) Next(t time.Time) time.Time {
	t = t.UTC()
	next := time.Date(t.Year(), t.Month(), t.Day(), d.Hour, d.Minute, 0, 0, time.UTC)
	if !next.After(t) {
		next = next.AddDate(0, 0, 1)
	}
	return next
}

type runArgs struct{}

func (runArgs) Kind() string { return "atlas_backup" }

type worker struct {
	river.WorkerDefaults[runArgs]
	job *Job
}

// Timeout replaces the queue's short default; a large instance can take hours.
func (*worker) Timeout(*river.Job[runArgs]) time.Duration { return 6 * time.Hour }

func (w *worker) Work(ctx context.Context, _ *river.Job[runArgs]) error {
	_, _, err := w.job.Run(ctx)
	if err != nil {
		w.job.Log.Error("scheduled backup failed", "err", err)
	}
	return err
}

const queueName = "backup"

// Register adds the scheduled backup to a River client configuration. Only the elected
// leader enqueues periodic jobs, so replicas do not duplicate runs.
func (j *Job) Register(cfg *river.Config, at Daily) {
	river.AddWorker(cfg.Workers, &worker{job: j})
	cfg.Queues[queueName] = river.QueueConfig{MaxWorkers: 1}
	cfg.PeriodicJobs = append(cfg.PeriodicJobs, river.NewPeriodicJob(at, func() (river.JobArgs, *river.InsertOpts) {
		return runArgs{}, &river.InsertOpts{Queue: queueName, MaxAttempts: 3}
	}, nil))
}

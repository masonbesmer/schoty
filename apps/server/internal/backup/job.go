package backup

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"log/slog"
	"os"
	"slices"
	"time"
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

// leftoverAge is how long a temporary file must be unchanged before a sweep may remove it.
const leftoverAge = time.Minute

// Sweep removes the temporary files of backups that a crash interrupted from the target
// directory and the spool directory, keeping those of backups still running (A12-2).
func (j *Job) Sweep() {
	dirs := []string{j.Source.TempDir}
	if dirs[0] == "" {
		dirs[0] = os.TempDir()
	}
	if d, ok := j.Store.(localStore); ok && string(d) != dirs[0] {
		dirs = append(dirs, string(d))
	}
	for _, dir := range dirs {
		removed, err := sweepLeftovers(dir, time.Now().Add(-leftoverAge))
		if err != nil {
			j.Log.Warn("backup leftovers", "dir", dir, "err", err)
		}
		for _, name := range removed {
			j.Log.Info("backup leftover removed", "file", name)
		}
	}
}

// Missing archives are noted in backup_runs.error of their succeeded run, so the admin
// page, the metrics and `admin upgrade check` stop offering them (A13-3).
const (
	archivePruned  = "Removed by retention."
	archiveMissing = "The archive is no longer in the backup target."
	// restoredActive closes the runs a restored archive was written during. It is not a
	// failure of this installation, so it does not hold back the day's scheduled run.
	restoredActive = "Active when the restored archive was written; the archive itself is the result."
)

// NoteMissing notes succeeded runs whose archive is not in the store: deleted by hand, or
// runs restored from another installation's archive.
func (j *Job) NoteMissing(ctx context.Context) error {
	var listed time.Time // on the database clock, which wrote finished_at
	if err := j.Source.Owner.QueryRow(ctx, `SELECT now()`).Scan(&listed); err != nil {
		return err
	}
	names, err := j.Store.List(ctx)
	if err != nil {
		return err
	}
	return j.noteMissing(ctx, names, listed)
}

// noteMissing notes succeeded runs that finished before names was listed at listed and
// whose archive is not among names.
func (j *Job) noteMissing(ctx context.Context, names []string, listed time.Time) error {
	if names == nil {
		names = []string{} // ANY(NULL) would match nothing
	}
	_, err := j.Source.Owner.Exec(ctx, `UPDATE backup_runs SET error = $3 WHERE state = 'succeeded' AND error IS NULL
		AND archive IS NOT NULL AND finished_at < $2 AND NOT archive = ANY($1)`, names, listed, archiveMissing)
	return err
}

// Run creates and publishes one archive and returns its name.
func (j *Job) Run(ctx context.Context) (string, *Result, error) {
	j.Sweep()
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
	var listed time.Time // for noteMissing; zero (nothing noted) if unreadable
	_ = j.Source.Owner.QueryRow(ctx, `SELECT now()`).Scan(&listed)
	names, err := j.Store.List(ctx)
	if err != nil {
		return name, res, fmt.Errorf("list for retention: %w", err)
	}
	drop := prune(names, name, j.KeepDaily, j.KeepWeekly, j.now())
	for _, old := range drop {
		if err := j.Store.Delete(ctx, old); err != nil {
			return name, res, fmt.Errorf("retention delete %s: %w", old, err)
		}
		j.Log.Info("backup pruned", "archive", old)
	}
	// The archive is safe; history notes are best effort.
	if _, err := j.Source.Owner.Exec(ctx, `UPDATE backup_runs SET error = $2 WHERE state = 'succeeded' AND error IS NULL
		AND archive = ANY($1)`, append([]string{}, drop...), archivePruned); err != nil {
		j.Log.Warn("backup history", "err", err)
	} else if err := j.noteMissing(ctx, slices.DeleteFunc(names, func(n string) bool { return slices.Contains(drop, n) }), listed); err != nil {
		j.Log.Warn("backup history", "err", err)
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

// keepRecent: every archive younger than this is kept besides the per-day and per-week
// rule, so a second backup on the same day (an upgrade's pre-upgrade backup followed by
// the scheduled one) does not prune the first (ADR 0100).
const keepRecent = 24 * time.Hour

// prune keeps every archive younger than keepRecent at now, the newest archive of each of
// the last keepDaily days and of each of the last keepWeekly ISO weeks, plus current (just
// verified). Unrecognized names are kept.
func prune(names []string, current string, keepDaily, keepWeekly int, now time.Time) []string {
	type archive struct {
		name string
		at   time.Time
	}
	var all []archive
	for _, n := range names {
		if t, ok := ArchiveTime(n); ok {
			all = append(all, archive{n, t})
		}
	}
	slices.SortFunc(all, func(a, b archive) int { return b.at.Compare(a.at) })
	keep := map[string]bool{current: true}
	days, weeks := map[string]bool{}, map[string]bool{}
	for _, a := range all {
		if a.at.After(now.Add(-keepRecent)) {
			keep[a.name] = true
		}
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

//go:build integration

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"schoty/internal/backup"
	"schoty/internal/config"
	"schoty/internal/db"
	"schoty/internal/db/dbtest"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
)

// testConfig points the owner and app roles at the database of owner.
func testConfig(t *testing.T, owner, app *pgxpool.Pool) *config.Config {
	o := owner.Config().ConnConfig
	cfg := &config.Config{AttachmentRoot: t.TempDir(), MasterKey: make([]byte, 32), DB: config.DB{Host: o.Host,
		Port: strconv.Itoa(int(o.Port)), Name: o.Database, SSLMode: "disable", OwnerUser: o.User, OwnerPassword: o.Password}}
	if app != nil {
		cfg.DB.AppUser, cfg.DB.AppPassword = app.Config().ConnConfig.User, app.Config().ConnConfig.Password
	}
	cfg.Backup = config.Backup{Target: t.TempDir(), Runner: "worker", Daily: true, KeepDaily: 7, KeepWeekly: 4}
	return cfg
}

// runWorker runs backupWorker until want is true, then stops it with a cancel (SIGTERM).
func runWorker(t *testing.T, cfg *config.Config, want func() bool) {
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan error, 1)
	go func() { done <- backupWorker(ctx, cfg, slog.New(slog.NewTextHandler(t.Output(), nil))) }()
	deadline := time.Now().Add(30 * time.Second)
	for !want() {
		if time.Now().After(deadline) {
			cancel()
			t.Fatalf("worker did not finish in time: %v", <-done)
		}
		time.Sleep(200 * time.Millisecond)
	}
	cancel()
	if err := <-done; err != nil {
		t.Fatalf("worker stop: %v", err)
	}
}

// FS-1 (ADR 0069): a server without the owner role queues runs when a worker is
// configured, and the worker runs the queued manual run and the due scheduled run.
func TestBackupWorkerRunsQueuedAndScheduledRuns(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := t.Context()
	worker := testConfig(t, d.Owner, d.App)
	serve := *worker
	serve.DB.OwnerUser, serve.DB.OwnerPassword = "", ""
	log := slog.New(slog.DiscardHandler)
	var actor uuid.UUID
	if err := d.Owner.QueryRow(ctx, `INSERT INTO users (email, email_normalized, display_name, is_instance_admin, webauthn_handle)
		VALUES ('admin@example.test', 'admin@example.test', 'Admin', true, decode(md5('a') || md5('b'), 'hex')) RETURNING id`).Scan(&actor); err != nil {
		t.Fatal(err)
	}

	// Without a runner or an owner role backups are unavailable, with a reason.
	none := serve
	none.Backup.Runner = "serve"
	adm, err := backupAdmin(ctx, &none, d.App, log)
	if err != nil {
		t.Fatal(err)
	}
	st, err := adm.Status(ctx)
	if err != nil || st.Available || !strings.Contains(st.Reason, "SCHOTY_BACKUP_RUNNER=worker") {
		t.Fatalf("no runner: %+v %v", st, err)
	}
	if _, err := adm.RequestRun(ctx, actor, ""); !errors.Is(err, backup.ErrUnavailable) {
		t.Fatalf("no runner, request: %v", err)
	}
	if err := adm.SetSettings(ctx, actor, "", backup.Settings{Enabled: true, Time: "02:00", KeepDaily: 7, KeepWeekly: 4}); !errors.Is(err, backup.ErrUnavailable) {
		t.Fatalf("no runner, settings: %v", err)
	}

	// With runner=worker the app role alone queues runs and stores settings.
	adm, err = backupAdmin(ctx, &serve, d.App, log)
	if err != nil {
		t.Fatal(err)
	}
	if adm.Job != nil {
		t.Fatal("serve with runner=worker must not open an owner pool")
	}
	// Until a worker has run, and once it has not been seen for 3 minutes, backups are
	// unavailable with the reason (V10-1 G3).
	if st, err = adm.Status(ctx); err != nil || st.Available || !strings.Contains(st.Reason, "has not run yet") {
		t.Fatalf("worker never seen: %+v %v", st, err)
	}
	if _, err := adm.RequestRun(ctx, actor, ""); !errors.Is(err, backup.ErrWorkerDown) {
		t.Fatalf("worker never seen, request: %v", err)
	}
	if _, err := d.App.Exec(ctx, `INSERT INTO backup_worker (seen_at) VALUES (now())`); err == nil {
		t.Fatal("the app role must not record the worker")
	}
	if _, err := d.Owner.Exec(ctx, `INSERT INTO backup_worker (seen_at) VALUES (now() - interval '10 minutes')`); err != nil {
		t.Fatal(err)
	}
	if st, err = adm.Status(ctx); err != nil || st.Available || !strings.Contains(st.Reason, "not been seen since") {
		t.Fatalf("worker stale: %+v %v", st, err)
	}
	if err := backup.WorkerSeen(ctx, d.Owner); err != nil {
		t.Fatal(err)
	}
	if st, err = adm.Status(ctx); err != nil || !st.Available || st.Reason != "" {
		t.Fatalf("worker runner status: %+v %v", st, err)
	}
	slot := time.Now().UTC().Add(-time.Hour).Format("15:04") // the slot an hour ago is due
	if err := adm.SetSettings(ctx, actor, "", backup.Settings{Enabled: true, Time: slot, KeepDaily: 7, KeepWeekly: 4}); err != nil {
		t.Fatal(err)
	}
	// Scheduled backups wait for setup (ADR 0100); this database's administrator was inserted directly.
	if _, err := d.Owner.Exec(ctx, `UPDATE instance_settings SET setup_completed_at = now()`); err != nil {
		t.Fatal(err)
	}
	run, err := adm.RequestRun(ctx, actor, "")
	if err != nil || run.State != "queued" {
		t.Fatalf("queued run: %+v %v", run, err)
	}

	state := func(where string) func() bool {
		return func() bool {
			var n int
			_ = d.Owner.QueryRow(ctx, `SELECT count(*) FROM backup_runs WHERE state = 'succeeded' AND `+where).Scan(&n)
			return n == 1
		}
	}
	// The first tick runs immediately: it takes the queued manual run.
	runWorker(t, worker, state("id = '"+run.ID.String()+"'"))
	// A restarted worker ticks again at once: the scheduled slot is due. Archive names
	// have one-second resolution.
	time.Sleep(1100 * time.Millisecond)
	runWorker(t, worker, state("trigger = 'scheduled'"))
	// A worker stopped by SIGTERM is reported at once.
	if st, err = adm.Status(ctx); err != nil || len(st.Runs) != 2 || st.LastSuccess == nil || st.LastSuccess.Archive == nil ||
		st.Available || !strings.Contains(st.Reason, "has stopped") {
		t.Fatalf("after worker: %+v %v", st, err)
	}
	store, err := backupStore(worker)
	if err != nil {
		t.Fatal(err)
	}
	if names, err := store.List(ctx); err != nil || len(names) == 0 { // retention keeps one a day
		t.Fatalf("archives in target: %v %v", names, err)
	}
}

// The worker refuses a database the migrate service has not migrated.
func TestBackupWorkerRefusesUnmigratedSchema(t *testing.T) {
	t.Parallel()
	cfg := testConfig(t, dbtest.Empty(t), nil)
	err := backupWorker(t.Context(), cfg, slog.New(slog.DiscardHandler))
	if err == nil || !strings.Contains(err.Error(), "migrate") {
		t.Fatalf("unmigrated schema: %v", err)
	}
}

// slowStore counts Puts and holds each one for delay, or until the context ends.
type slowStore struct {
	backup.Store
	delay time.Duration
	puts  atomic.Int32
}

func (s *slowStore) Put(ctx context.Context, name string, write func(io.Writer) error) error {
	s.puts.Add(1)
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(s.delay):
	}
	return s.Store.Put(ctx, name, write)
}

func scheduler(t *testing.T, d *dbtest.DB, store backup.Store) *backup.Scheduler {
	job := &backup.Job{Source: backup.Source{Owner: d.Owner, AttachmentRoot: t.TempDir(), MasterKey: make([]byte, 32), AppVersion: "test"},
		Store: store, KeepDaily: 7, KeepWeekly: 4, Log: slog.New(slog.DiscardHandler)}
	return &backup.Scheduler{Worker: true, Admin: &backup.Admin{Pool: d.Owner, Job: job,
		Defaults: backup.Settings{Enabled: false, Time: "02:00", KeepDaily: 7, KeepWeekly: 4}}}
}

func countRuns(t *testing.T, d *dbtest.DB, where string) int {
	var n int
	if err := d.Owner.QueryRow(t.Context(), `SELECT count(*) FROM backup_runs WHERE `+where).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

// V10-1 T2, S2, V10S-8: two workers never run the same row; a stopped worker's run is
// recorded failed; a running row with a future heartbeat, or one the worker did not claim
// (written by the app role), is stale.
func TestBackupSchedulerConcurrencyAndCancel(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := t.Context()
	local, err := backup.OpenStore(backup.StoreConfig{Target: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	store := &slowStore{Store: local, delay: time.Second}
	// The schedule is off: whichever worker ticks second, it finds nothing to claim.
	if _, err := d.Owner.Exec(ctx, `INSERT INTO backup_runs (trigger, state) VALUES ('manual', 'queued')`); err != nil {
		t.Fatal(err)
	}
	// Two workers tick at once: one takes the queued run, the other does nothing.
	var wg sync.WaitGroup
	for range 2 {
		wg.Go(func() {
			if err := scheduler(t, d, store).Tick(ctx); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	if n := store.puts.Load(); n != 1 || countRuns(t, d, "true") != 1 || countRuns(t, d, "state = 'succeeded'") != 1 {
		t.Fatalf("two workers: %d archives, %d runs", n, countRuns(t, d, "true"))
	}

	// SIGTERM during a backup: the run is closed as failed, not left running.
	if _, err := d.Owner.Exec(ctx, `INSERT INTO backup_runs (trigger, state) VALUES ('manual', 'queued')`); err != nil {
		t.Fatal(err)
	}
	store.delay = time.Hour
	stop, cancel := context.WithCancel(ctx)
	done := make(chan error, 1)
	go func() { done <- scheduler(t, d, store).Tick(stop) }()
	for countRuns(t, d, "state = 'running'") == 0 {
		time.Sleep(50 * time.Millisecond)
	}
	cancel()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if countRuns(t, d, "state = 'failed' AND error LIKE '%context canceled%' AND finished_at IS NOT NULL") != 1 {
		t.Fatal("a cancelled run must be recorded failed")
	}

	// A running row with a heartbeat in the future would block every run; it is stale.
	if _, err := d.Owner.Exec(ctx, `INSERT INTO backup_runs (trigger, state, started_at, heartbeat_at)
		VALUES ('manual', 'running', now(), now() + interval '1 day')`); err != nil {
		t.Fatal(err)
	}
	if err := scheduler(t, d, store).Tick(ctx); err != nil {
		t.Fatal(err)
	}
	if countRuns(t, d, "state = 'interrupted'") != 1 {
		t.Fatal("a running row with a future heartbeat must be marked interrupted")
	}

	// The app role keeps a fake row "running" with a fresh heartbeat: the worker did not
	// claim it, so it is interrupted, and a queued run then proceeds.
	store.delay = 0
	if _, err := d.App.Exec(ctx, `INSERT INTO backup_runs (trigger, state, started_at, heartbeat_at) VALUES ('manual', 'running', now(), now())`); err != nil {
		t.Fatal(err)
	}
	if err := scheduler(t, d, store).Tick(ctx); err != nil {
		t.Fatal(err)
	}
	if countRuns(t, d, "state = 'interrupted'") != 2 {
		t.Fatal("a running row the worker did not claim must be marked interrupted")
	}
	if _, err := d.App.Exec(ctx, `INSERT INTO backup_runs (trigger, state) VALUES ('manual', 'queued')`); err != nil {
		t.Fatal(err)
	}
	time.Sleep(1100 * time.Millisecond) // archive names have one-second resolution
	if err := scheduler(t, d, store).Tick(ctx); err != nil {
		t.Fatal(err)
	}
	if countRuns(t, d, "state = 'succeeded'") != 2 {
		t.Fatal("the queued run must succeed after the fake row is cleared")
	}
	var claimed *uuid.UUID
	if err := d.Owner.QueryRow(ctx, `SELECT run_id FROM backup_worker`).Scan(&claimed); err != nil || claimed != nil {
		t.Fatalf("finished run still recorded as claimed: %v %v", claimed, err)
	}
}

// A12-7 (ADR 0100): a new installation takes no scheduled backup before setup is
// completed; the day's slot that has passed runs on the first tick after it.
func TestScheduledBackupsWaitForSetup(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	store, err := backup.OpenStore(backup.StoreConfig{Target: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	s := scheduler(t, d, store)
	s.Admin.Defaults = backup.Settings{Enabled: true, Time: time.Now().UTC().Add(-time.Hour).Format("15:04"), KeepDaily: 7, KeepWeekly: 4}
	if err := s.Tick(t.Context()); err != nil {
		t.Fatal(err)
	}
	if n := countRuns(t, d, "true"); n != 0 {
		t.Fatalf("scheduled backup before setup: %d runs", n)
	}
	if _, err := d.Owner.Exec(t.Context(), `UPDATE instance_settings SET setup_completed_at = now()`); err != nil {
		t.Fatal(err)
	}
	if err := s.Tick(t.Context()); err != nil {
		t.Fatal(err)
	}
	if n := countRuns(t, d, "trigger = 'scheduled' AND state = 'succeeded'"); n != 1 {
		t.Fatalf("scheduled backup after setup: %d runs", n)
	}
}

// The app role locking backup_runs stalls a worker tick for lock_timeout, not for the
// 6-hour run timeout (V10S-10).
func TestBackupWorkerLockTimeout(t *testing.T) {
	// Serial (ADR 0202): contends on a table lock on purpose.
	d := dbtest.New(t)
	o := d.Owner.Config().ConnConfig
	prod, err := db.ConnectApp(t.Context(), db.WorkerApplicationName, o.Host, strconv.Itoa(int(o.Port)), o.Database, "disable", o.User, o.Password, 2)
	if err != nil {
		t.Fatal(err)
	}
	defer prod.Close()
	// The worker's connections wait at most 30 s for a lock in production. The tick below runs
	// on a copy of that configuration with 1 s, so the test does not wait half a minute (ADR 0202).
	var shown string
	if err := prod.QueryRow(t.Context(), `SHOW lock_timeout`).Scan(&shown); err != nil || shown != "30s" {
		t.Fatalf("worker lock_timeout %q, %v; want 30s", shown, err)
	}
	cfg := prod.Config()
	cfg.ConnConfig.RuntimeParams["lock_timeout"] = "1s"
	worker, err := pgxpool.NewWithConfig(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer worker.Close()
	tx, err := d.App.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(t.Context()) }()
	if _, err := tx.Exec(t.Context(), `LOCK TABLE backup_runs`); err != nil {
		t.Fatal(err)
	}
	s := scheduler(t, d, nil)
	s.Admin.Pool = worker
	start := time.Now()
	err = s.Tick(t.Context())
	if err == nil || !strings.Contains(err.Error(), "lock timeout") || time.Since(start) > 10*time.Second {
		t.Fatalf("tick under a held lock: %v after %s", err, time.Since(start))
	}
}

// The backup barrier held by another session fails the backup instead of stalling it
// (V10S-9; the wait is 10 minutes, cut short here by the context).
func TestBackupBarrierHeldElsewhere(t *testing.T) {
	// Serial (ADR 0202): holds the backup barrier on purpose.
	d := dbtest.New(t)
	conn, err := d.Owner.Acquire(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Release()
	if _, err := conn.Exec(t.Context(), `SELECT pg_advisory_lock($1)`, db.BackupBarrier); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	_, err = backup.Create(ctx, backup.Source{Owner: d.Owner, AttachmentRoot: t.TempDir(), MasterKey: make([]byte, 32), AppVersion: "test"}, io.Discard)
	if err == nil || !strings.Contains(err.Error(), "backup barrier held by another session") {
		t.Fatalf("barrier held elsewhere: %v", err)
	}
	if _, err := conn.Exec(t.Context(), `SELECT pg_advisory_unlock($1)`, db.BackupBarrier); err != nil {
		t.Fatal(err)
	}
}

// Restore refuses while the backup worker is connected (V10-1 G4).
func TestRestoreRefusesWhileBackupWorkerConnected(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	if err := backup.WorkerSeen(t.Context(), d.Owner); err != nil {
		t.Fatal(err)
	}
	var archive bytes.Buffer
	res, err := backup.Create(t.Context(), backup.Source{Owner: d.Owner, AttachmentRoot: t.TempDir(), MasterKey: make([]byte, 32),
		AppVersion: "test"}, &archive)
	if err != nil {
		t.Fatal(err)
	}
	for _, table := range res.Manifest.Tables { // V10-1 N3: the worker record is not data
		if table.Name == "backup_worker" {
			t.Fatal("backup_worker must not be archived")
		}
	}
	target := dbtest.Empty(t)
	o := target.Config().ConnConfig
	worker, err := db.ConnectApp(t.Context(), db.WorkerApplicationName, o.Host, strconv.Itoa(int(o.Port)), o.Database, "disable", o.User, o.Password, 1)
	if err != nil {
		t.Fatal(err)
	}
	defer worker.Close()
	if err := worker.Ping(t.Context()); err != nil {
		t.Fatal(err)
	}
	_, err = backup.Restore(t.Context(), func() (io.ReadCloser, error) { return io.NopCloser(bytes.NewReader(archive.Bytes())), nil },
		backup.Target{Owner: target, AppRole: "schoty_app", AttachmentRoot: t.TempDir() + "/attachments", MasterKey: make([]byte, 32)})
	if !errors.Is(err, backup.ErrTargetRunning) || !strings.Contains(err.Error(), "backup worker") {
		t.Fatalf("restore beside a running worker: %v", err)
	}
}

// A13-3: `admin upgrade check` names as last verified backup only a run whose archive is
// still in the target, not one retention pruned or one restored from another installation.
func TestUpgradeCheckNamesOnlyArchivesInTarget(t *testing.T) {
	// Serial (ADR 0202): replaces os.Stdout.
	d := dbtest.New(t)
	cfg := testConfig(t, d.Owner, d.App)
	kept, pruned := "schoty-backup-20261214T190000Z.tar.gz", "schoty-backup-20261214T191000Z.tar.gz"
	if err := os.WriteFile(filepath.Join(cfg.Backup.Target, kept), []byte("x"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Owner.Exec(t.Context(), `INSERT INTO backup_runs (trigger, state, archive, finished_at) VALUES
		('manual', 'succeeded', $1, now() - interval '1 hour'), ('manual', 'succeeded', $2, now())`, kept, pruned); err != nil {
		t.Fatal(err)
	}
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	stdout := os.Stdout
	os.Stdout = w
	err = upgradeCheck(t.Context(), cfg)
	os.Stdout = stdout
	w.Close()
	var out struct {
		Last struct{ Archive string } `json:"last_verified_backup"`
	}
	if jerr := json.NewDecoder(r).Decode(&out); err != nil || jerr != nil || out.Last.Archive != kept {
		t.Fatalf("upgrade check: %+v %v %v", out, err, jerr)
	}
}

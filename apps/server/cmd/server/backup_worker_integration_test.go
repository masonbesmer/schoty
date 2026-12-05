//go:build integration

package main

import (
	"context"
	"errors"
	"log/slog"
	"strconv"
	"strings"
	"testing"
	"time"

	"schoty/internal/backup"
	"schoty/internal/config"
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
	if st, err = adm.Status(ctx); err != nil || !st.Available || st.Reason != "" {
		t.Fatalf("worker runner status: %+v %v", st, err)
	}
	slot := time.Now().UTC().Add(-time.Hour).Format("15:04") // the slot an hour ago is due
	if err := adm.SetSettings(ctx, actor, "", backup.Settings{Enabled: true, Time: slot, KeepDaily: 7, KeepWeekly: 4}); err != nil {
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
	if st, err = adm.Status(ctx); err != nil || len(st.Runs) != 2 || st.LastSuccess == nil || st.LastSuccess.Archive == nil {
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
	cfg := testConfig(t, dbtest.Empty(t), nil)
	err := backupWorker(t.Context(), cfg, slog.New(slog.DiscardHandler))
	if err == nil || !strings.Contains(err.Error(), "migrate") {
		t.Fatalf("unmigrated schema: %v", err)
	}
}

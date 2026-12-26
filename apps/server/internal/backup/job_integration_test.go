//go:build integration

package backup_test

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net/url"
	"os"
	"slices"
	"testing"
	"time"

	"schoty/internal/backup"
	"schoty/internal/db/dbtest"

	"github.com/jackc/pgx/v5"
	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"
)

// s3Config uses the disposable S3 gateway from deploy/compose.test.yaml.
func s3Config(t *testing.T) backup.StoreConfig {
	endpoint := os.Getenv("SCHOTY_TEST_S3_ENDPOINT")
	if endpoint == "" {
		t.Skip("SCHOTY_TEST_S3_ENDPOINT not set")
	}
	u, _ := url.Parse(endpoint)
	client, err := minio.New(u.Host, &minio.Options{Creds: credentials.NewStaticV4("schoty-test", "schoty-test-only-secret", "")})
	if err != nil {
		t.Fatal(err)
	}
	bucket := "schoty-" + time.Now().UTC().Format("20060102150405")
	deadline := time.Now().Add(20 * time.Second)
	for {
		err := client.MakeBucket(t.Context(), bucket, minio.MakeBucketOptions{})
		if err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal(err)
		}
		time.Sleep(500 * time.Millisecond)
	}
	return backup.StoreConfig{Target: "s3://" + bucket + "/instance-a", S3Endpoint: endpoint,
		S3AccessKeyID: "schoty-test", S3SecretKey: "schoty-test-only-secret"}
}

func runRetention(t *testing.T, store backup.Store) {
	d := dbtest.New(t)
	day := time.Date(2026, 11, 20, 2, 0, 0, 0, time.UTC)
	job := &backup.Job{Source: backup.Source{Owner: d.Owner, AttachmentRoot: t.TempDir(), MasterKey: make([]byte, 32), AppVersion: "test"},
		Store: store, KeepDaily: 2, KeepWeekly: 1, Log: slog.New(slog.DiscardHandler), Now: func() time.Time { return day }}
	for range 4 {
		if _, _, err := job.Run(t.Context()); err != nil {
			t.Fatal(err)
		}
		day = day.AddDate(0, 0, 1)
	}
	names, err := store.List(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	slices.Sort(names)
	want := []string{"schoty-backup-20261122T020000Z.tar.gz", "schoty-backup-20261123T020000Z.tar.gz"}
	if !slices.Equal(names, want) {
		t.Fatalf("retention kept %v, want %v", names, want)
	}
	r, err := store.Open(t.Context(), want[1])
	if err != nil {
		t.Fatal(err)
	}
	r.Close()
	if _, err := backup.Verify(func() (io.ReadCloser, error) { return store.Open(context.Background(), want[1]) }, nil); err != nil {
		t.Fatal(err)
	}

	// A failed write publishes nothing.
	boom := errors.New("boom")
	if err := store.Put(t.Context(), backup.ArchiveName(day, false), func(w io.Writer) error {
		_, _ = w.Write(make([]byte, 1<<20))
		return boom
	}); !errors.Is(err, boom) {
		t.Fatalf("failed write: %v", err)
	}
	if after, _ := store.List(t.Context()); len(after) != 2 {
		t.Fatalf("failed write left an object: %v", after)
	}
}

func TestScheduledJobLocalRetention(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	store, err := backup.OpenStore(backup.StoreConfig{Target: dir})
	if err != nil {
		t.Fatal(err)
	}
	runRetention(t, store)
	entries, _ := os.ReadDir(dir)
	for _, e := range entries {
		if info, _ := e.Info(); info.Mode().Perm() != 0600 {
			t.Fatalf("%s mode %v", e.Name(), info.Mode().Perm())
		}
	}
	if len(entries) != 2 {
		t.Fatalf("temporary files left behind: %d entries", len(entries))
	}
}

func TestScheduledJobS3Retention(t *testing.T) {
	t.Parallel()
	store, err := backup.OpenStore(s3Config(t))
	if err != nil {
		t.Fatal(err)
	}
	runRetention(t, store)
}

// A13-3 / A12-4: a run whose archive retention pruned, or that names an archive this
// target never held (restored from another installation), is noted and no longer counts
// as the last successful backup.
func TestRunsNoteMissingArchives(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := t.Context()
	store, err := backup.OpenStore(backup.StoreConfig{Target: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	clock := time.Date(2026, 12, 14, 19, 0, 0, 0, time.UTC)
	job := &backup.Job{Source: backup.Source{Owner: d.Owner, AttachmentRoot: t.TempDir(), MasterKey: make([]byte, 32), AppVersion: "test"},
		Store: store, KeepDaily: 1, KeepWeekly: 1, Log: slog.New(slog.DiscardHandler),
		Now: func() time.Time { clock = clock.Add(time.Minute); return clock }}
	succeeded := func(archive string, finished string) {
		t.Helper()
		if _, err := d.Owner.Exec(ctx, `INSERT INTO backup_runs (trigger, state, archive, created_at, finished_at)
			VALUES ('manual', 'succeeded', $1, now() - $2::interval, now() - $2::interval)`, archive, finished); err != nil {
			t.Fatal(err)
		}
	}
	succeeded("schoty-backup-20261101T020000Z.tar.gz", "2 hours") // another installation's
	first, _, err := job.Run(ctx)
	if err != nil {
		t.Fatal(err)
	}
	succeeded(first, "1 hour")
	clock = clock.Add(25 * time.Hour)
	// A day later in the same ISO week: first is older than 24 h and neither the newest of
	// the kept day nor of the week, so retention prunes it (ADR 0100).
	second, _, err := job.Run(ctx)
	if err != nil {
		t.Fatal(err)
	}
	succeeded(second, "0 seconds")
	if err := job.NoteMissing(ctx); err != nil {
		t.Fatal(err)
	}
	notes := map[string]string{}
	rows, _ := d.Owner.Query(ctx, `SELECT archive, COALESCE(error, '') FROM backup_runs`)
	var archive, note string
	if _, err := pgx.ForEachRow(rows, []any{&archive, &note}, func() error { notes[archive] = note; return nil }); err != nil {
		t.Fatal(err)
	}
	if notes["schoty-backup-20261101T020000Z.tar.gz"] != "The archive is no longer in the backup target." ||
		notes[first] != "Removed by retention." || notes[second] != "" {
		t.Fatalf("notes: %v", notes)
	}
	adm := &backup.Admin{Pool: d.App, Job: job, Defaults: backup.Settings{Time: "02:00", KeepDaily: 7, KeepWeekly: 4}}
	if st, err := adm.Status(ctx); err != nil || st.LastSuccess == nil || *st.LastSuccess.Archive != second {
		t.Fatalf("last success: %+v %v", st.LastSuccess, err)
	}
}

// A restored installation's history holds the source's scheduled runs of the day. Their
// archives are not in this target, so they do not count, and the first tick takes the
// day's backup (A12-2, ADR 0116).
func TestRestoredRunsDoNotFillTheScheduledSlot(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := t.Context()
	store, err := backup.OpenStore(backup.StoreConfig{Target: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	job := &backup.Job{Source: backup.Source{Owner: d.Owner, AttachmentRoot: t.TempDir(), MasterKey: make([]byte, 32), AppVersion: "test"},
		Store: store, KeepDaily: 7, KeepWeekly: 4, Log: slog.New(slog.DiscardHandler)}
	// The slot was an hour ago (yesterday's slot when that is before midnight UTC): the
	// source's runs below were created after it.
	adm := &backup.Admin{Pool: d.App, Job: job, Defaults: backup.Settings{Enabled: true,
		Time: time.Now().UTC().Add(-time.Hour).Format("15:04"), KeepDaily: 7, KeepWeekly: 4}}
	for _, stmt := range []string{
		`UPDATE instance_settings SET setup_completed_at = now() - interval '1 day'`,
		// The source's scheduled backup of the day, and the run its archive was written during.
		`INSERT INTO backup_runs (trigger, state, archive, created_at, started_at, finished_at)
			VALUES ('scheduled', 'succeeded', 'schoty-backup-20261215T155300Z.tar.gz', now() - interval '20 minutes', now() - interval '20 minutes', now() - interval '19 minutes')`,
		`INSERT INTO backup_runs (trigger, state, created_at, started_at, heartbeat_at)
			VALUES ('scheduled', 'running', now() - interval '10 minutes', now() - interval '10 minutes', now() - interval '10 minutes')`,
		// What Restore does to it.
		`UPDATE backup_runs SET state = 'interrupted', finished_at = now(),
			error = 'Active when the restored archive was written; the archive itself is the result.' WHERE state = 'running'`,
	} {
		if _, err := d.Owner.Exec(ctx, stmt); err != nil {
			t.Fatal(err)
		}
	}
	if err := job.NoteMissing(ctx); err != nil { // as the worker does when it starts
		t.Fatal(err)
	}
	sched := &backup.Scheduler{Admin: adm}
	for range 2 {
		if err := sched.Tick(ctx); err != nil {
			t.Fatal(err)
		}
	}
	names, err := store.List(ctx)
	var own int
	if err == nil {
		err = d.Owner.QueryRow(ctx, `SELECT count(*) FROM backup_runs WHERE trigger = 'scheduled' AND state = 'succeeded' AND error IS NULL`).Scan(&own)
	}
	if err != nil || len(names) != 1 || own != 1 {
		t.Fatalf("restored installation's scheduled backup: archives %v, runs %d, %v", names, own, err)
	}
}

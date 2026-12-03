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
	store, err := backup.OpenStore(s3Config(t))
	if err != nil {
		t.Fatal(err)
	}
	runRetention(t, store)
}

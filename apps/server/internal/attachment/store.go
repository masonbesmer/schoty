// Package attachment stores opaque, verified objects under a private filesystem root.
package attachment

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"os"
	"path"
	"time"

	"schoty/internal/db"
	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/riverdriver/riverpgxv5"
)

var (
	ErrInvalidBytes = errors.New("attachment bytes do not match the reservation")
	ErrBusy         = errors.New("attachment upload already in progress")
)

const queueName = "attachment-cleanup"

type Store struct {
	root       *os.Root
	client     *river.Client[pgx.Tx]
	MaxBytes   int64
	QuotaBytes int64
}

func Open(path string, maxBytes, quotaBytes int64) (*Store, error) {
	if maxBytes < 1 || quotaBytes < maxBytes {
		return nil, errors.New("invalid storage limits")
	}
	if err := os.MkdirAll(path, 0700); err != nil {
		return nil, err
	}
	root, err := os.OpenRoot(path)
	if err != nil {
		return nil, err
	}
	client, err := river.NewClient(riverpgxv5.New(nil), &river.Config{})
	if err != nil {
		root.Close()
		return nil, err
	}
	return &Store{root: root, client: client, MaxBytes: maxBytes, QuotaBytes: quotaBytes}, nil
}
func (s *Store) Close() error { return s.root.Close() }

func objectName(org, id uuid.UUID) string { return org.String() + "/" + id.String() }

type StagedFile struct {
	store     *Store
	name      string
	MediaType string
}

func (f *StagedFile) Abort() {
	if f.name != "" {
		_ = f.store.root.Remove(f.name + ".part")
	}
}
func (f *StagedFile) Commit() error {
	name := f.name
	if err := f.store.root.Rename(name+".part", name+".blob"); err != nil {
		return err
	}
	f.name = ""
	dir, err := f.store.root.Open(path.Dir(name))
	if err != nil {
		return err
	}
	defer dir.Close()
	return dir.Sync()
}

func (s *Store) Stage(org, id uuid.UUID, size int64, digest string, input io.Reader) (*StagedFile, error) {
	if size < 1 || size > s.MaxBytes || input == nil {
		return nil, ErrInvalidBytes
	}
	if err := s.root.Mkdir(org.String(), 0700); err != nil && !errors.Is(err, os.ErrExist) {
		return nil, err
	}
	name := objectName(org, id)
	file, err := s.root.OpenFile(name+".part", os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
	if errors.Is(err, os.ErrExist) {
		return nil, ErrBusy
	}
	if err != nil {
		return nil, err
	}
	staged := &StagedFile{store: s, name: name, MediaType: "application/octet-stream"}
	ok := false
	defer func() {
		_ = file.Close()
		if !ok {
			staged.Abort()
		}
	}()
	hash := sha256.New()
	n, err := io.Copy(io.MultiWriter(file, hash), io.LimitReader(input, size+1))
	if err != nil {
		return nil, err
	}
	if n != size || hex.EncodeToString(hash.Sum(nil)) != digest {
		return nil, ErrInvalidBytes
	}
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return nil, err
	}
	// MIME is derived from the bytes. Only bounded raster formats are eligible
	// for inline display. Other objects are always served as downloads.
	if cfg, format, err := image.DecodeConfig(file); err == nil && cfg.Width > 0 && cfg.Height > 0 && int64(cfg.Width) <= 40_000_000/int64(cfg.Height) {
		staged.MediaType = "image/" + format
	}
	if err := file.Sync(); err != nil {
		return nil, err
	}
	if err := file.Close(); err != nil {
		return nil, err
	}
	ok = true
	return staged, nil
}

func (s *Store) Read(org, id uuid.UUID, size int64) (*os.File, error) {
	f, err := s.root.Open(objectName(org, id) + ".blob")
	if err != nil {
		return nil, err
	}
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() != size {
		f.Close()
		if err != nil {
			return nil, err
		}
		return nil, ErrInvalidBytes
	}
	return f, nil
}

type cleanupArgs struct {
	OrgID        uuid.UUID `json:"org_id"`
	AttachmentID uuid.UUID `json:"attachment_id"`
}

func (cleanupArgs) Kind() string { return "schoty_attachment_cleanup" }

func (s *Store) Schedule(ctx context.Context, tx pgx.Tx, org, id uuid.UUID, at time.Time) error {
	_, err := s.client.InsertTx(ctx, tx, cleanupArgs{OrgID: org, AttachmentID: id}, &river.InsertOpts{
		Queue: queueName, ScheduledAt: at, MaxAttempts: 20,
	})
	return err
}

func (s *Store) Register(pool *pgxpool.Pool, cfg *river.Config) {
	river.AddWorker(cfg.Workers, &cleanupWorker{store: s, pool: pool})
	cfg.Queues[queueName] = river.QueueConfig{MaxWorkers: 2}
}

type cleanupWorker struct {
	river.WorkerDefaults[cleanupArgs]
	store *Store
	pool  *pgxpool.Pool
}

func (w *cleanupWorker) Work(ctx context.Context, job *river.Job[cleanupArgs]) error {
	org, id := job.Args.OrgID, job.Args.AttachmentID
	return db.InOrgTx(ctx, w.pool, org, func(tx pgx.Tx) error {
		// Taken first, before any row lock, so a running backup delays only this job.
		if held, err := db.TryHoldBackupBarrier(ctx, tx); err != nil {
			return err
		} else if !held {
			return river.JobSnooze(time.Minute)
		}
		q := sqlcdb.New(tx)
		if _, err := q.LockOrganization(ctx, org); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return nil
			}
			return err
		}
		row, err := q.GetIssueAttachment(ctx, sqlcdb.GetIssueAttachmentParams{OrgID: org, ID: id})
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if row.State != "deleting" {
			if row.ExpiresAt == nil {
				return nil
			}
			if wait := time.Until(*row.ExpiresAt); wait > 0 {
				return river.JobSnooze(wait)
			}
		}
		for _, suffix := range []string{".part", ".blob"} {
			if err := w.store.root.Remove(objectName(org, id) + suffix); err != nil && !errors.Is(err, os.ErrNotExist) {
				return err
			}
		}
		_, err = q.SetIssueAttachmentState(ctx, sqlcdb.SetIssueAttachmentStateParams{OrgID: org, ID: id, State: "deleted"})
		return err
	})
}

// Remove deletes a committed object (an import that rolled back).
func (s *Store) Remove(org, id uuid.UUID) error { return s.root.Remove(objectName(org, id) + ".blob") }

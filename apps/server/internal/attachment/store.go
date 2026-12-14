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
	"syscall"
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

func objectName(workspace, id uuid.UUID) string { return workspace.String() + "/" + id.String() }

// StagedFile is a verified upload under its temporary name. Its file stays open and
// locked until Commit or Abort, so another upload of the same reservation answers ErrBusy.
type StagedFile struct {
	store     *Store
	name      string
	file      *os.File
	MediaType string
}

func (f *StagedFile) Abort() {
	if f.name != "" {
		_ = f.store.root.Remove(f.name + ".part")
		f.name = ""
	}
	if f.file != nil {
		_ = f.file.Close()
		f.file = nil
	}
}
func (f *StagedFile) Commit() error {
	name := f.name
	if err := f.store.root.Rename(name+".part", name+".blob"); err != nil {
		f.Abort()
		return err
	}
	f.name = ""
	f.Abort() // releases the lock
	dir, err := f.store.root.Open(path.Dir(name))
	if err != nil {
		return err
	}
	defer dir.Close()
	return dir.Sync()
}

// lockFile takes an exclusive lock on f without waiting. An upload holds it on its .part
// file; the kernel releases it when the process ends.
func lockFile(f *os.File) bool {
	return syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB) == nil
}

// openPart opens name.part for a new upload, locked. A .part that another upload holds
// locked is busy; one nobody holds was left by a process that died mid-upload (A12-3)
// and is reused. Each candidate is checked to still be name.part once locked: a racing
// upload may have committed or replaced it in between.
func (s *Store) openPart(name string) (*os.File, error) {
	part := name + ".part"
	file, err := s.root.OpenFile(part, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
	if errors.Is(err, os.ErrExist) {
		file, err = s.root.OpenFile(part, os.O_RDWR, 0)
		if errors.Is(err, os.ErrNotExist) {
			return nil, ErrBusy // committed or aborted meanwhile
		}
	}
	if err != nil {
		return nil, err
	}
	if !lockFile(file) {
		file.Close()
		return nil, ErrBusy
	}
	info, err := file.Stat()
	current, cerr := s.root.Lstat(part)
	if err != nil || cerr != nil || !os.SameFile(info, current) {
		file.Close()
		return nil, ErrBusy
	}
	if err := file.Truncate(0); err != nil {
		file.Close()
		return nil, err
	}
	return file, nil
}

func (s *Store) Stage(workspace, id uuid.UUID, size int64, digest string, input io.Reader) (*StagedFile, error) {
	if size < 1 || size > s.MaxBytes || input == nil {
		return nil, ErrInvalidBytes
	}
	if err := s.root.Mkdir(workspace.String(), 0700); err != nil && !errors.Is(err, os.ErrExist) {
		return nil, err
	}
	name := objectName(workspace, id)
	file, err := s.openPart(name)
	if err != nil {
		return nil, err
	}
	staged := &StagedFile{store: s, name: name, file: file, MediaType: "application/octet-stream"}
	ok := false
	defer func() {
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
	ok = true
	return staged, nil
}

func (s *Store) Read(workspace, id uuid.UUID, size int64) (*os.File, error) {
	f, err := s.root.Open(objectName(workspace, id) + ".blob")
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
	WorkspaceID  uuid.UUID `json:"workspace_id"`
	AttachmentID uuid.UUID `json:"attachment_id"`
}

func (cleanupArgs) Kind() string { return "schoty_attachment_cleanup" }

func (s *Store) Schedule(ctx context.Context, tx pgx.Tx, workspace, id uuid.UUID, at time.Time) error {
	_, err := s.client.InsertTx(ctx, tx, cleanupArgs{WorkspaceID: workspace, AttachmentID: id}, &river.InsertOpts{
		Queue: queueName, ScheduledAt: at, MaxAttempts: 20,
	})
	return err
}

func (s *Store) Register(pool *pgxpool.Pool, cfg *river.Config) {
	river.AddWorker(cfg.Workers, &cleanupWorker{store: s, pool: pool})
	river.AddWorker(cfg.Workers, &purgeWorker{store: s, pool: pool})
	cfg.Queues[queueName] = river.QueueConfig{MaxWorkers: 2}
}

type cleanupWorker struct {
	river.WorkerDefaults[cleanupArgs]
	store *Store
	pool  *pgxpool.Pool
}

func (w *cleanupWorker) Work(ctx context.Context, job *river.Job[cleanupArgs]) error {
	workspace, id := job.Args.WorkspaceID, job.Args.AttachmentID
	return db.InWorkspaceTx(ctx, w.pool, workspace, func(tx pgx.Tx) error {
		// Taken first, before any row lock, so a running backup delays only this job.
		if held, err := db.TryHoldBackupBarrier(ctx, tx); err != nil {
			return err
		} else if !held {
			return river.JobSnooze(time.Minute)
		}
		q := sqlcdb.New(tx)
		if _, err := q.LockWorkspace(ctx, workspace); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return nil
			}
			return err
		}
		row, err := q.GetIssueAttachment(ctx, sqlcdb.GetIssueAttachmentParams{WorkspaceID: workspace, ID: id})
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
			if err := w.store.root.Remove(objectName(workspace, id) + suffix); err != nil && !errors.Is(err, os.ErrNotExist) {
				return err
			}
		}
		_, err = q.SetIssueAttachmentState(ctx, sqlcdb.SetIssueAttachmentStateParams{WorkspaceID: workspace, ID: id, State: "deleted"})
		return err
	})
}

type purgeArgs struct {
	WorkspaceID   uuid.UUID   `json:"workspace_id"`
	AttachmentIDs []uuid.UUID `json:"attachment_ids,omitempty"` // empty: the whole workspace
}

func (purgeArgs) Kind() string { return "schoty_attachment_purge" }

// SchedulePurge removes the files of purged rows (ADR 0082) once tx commits: the named
// attachments, or with none named every file of workspace. The rows are gone, so nothing is checked.
func (s *Store) SchedulePurge(ctx context.Context, tx pgx.Tx, workspace uuid.UUID, ids []uuid.UUID) error {
	_, err := s.client.InsertTx(ctx, tx, purgeArgs{WorkspaceID: workspace, AttachmentIDs: ids}, &river.InsertOpts{Queue: queueName, MaxAttempts: 20})
	return err
}

type purgeWorker struct {
	river.WorkerDefaults[purgeArgs]
	store *Store
	pool  *pgxpool.Pool
}

func (w *purgeWorker) Work(ctx context.Context, job *river.Job[purgeArgs]) error {
	return pgx.BeginFunc(ctx, w.pool, func(tx pgx.Tx) error {
		// A running backup keeps the files it is copying.
		if held, err := db.TryHoldBackupBarrier(ctx, tx); err != nil {
			return err
		} else if !held {
			return river.JobSnooze(time.Minute)
		}
		workspace := job.Args.WorkspaceID
		if len(job.Args.AttachmentIDs) == 0 {
			return w.store.root.RemoveAll(workspace.String())
		}
		for _, id := range job.Args.AttachmentIDs {
			for _, suffix := range []string{".part", ".blob"} {
				if err := w.store.root.Remove(objectName(workspace, id) + suffix); err != nil && !errors.Is(err, os.ErrNotExist) {
					return err
				}
			}
		}
		return nil
	})
}

// Remove deletes a committed object (an import that rolled back).
func (s *Store) Remove(workspace, id uuid.UUID) error {
	return s.root.Remove(objectName(workspace, id) + ".blob")
}

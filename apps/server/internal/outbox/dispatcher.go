// Package outbox publishes committed tenant events to a durable replay index.
package outbox

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"schoty/internal/db"
	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/riverdriver/riverpgxv5"
)

const dispatchQueue = "outbox"

type dispatchArgs struct {
	OrgID uuid.UUID `json:"org_id"`
	Seq   int64     `json:"seq"`
}

func (dispatchArgs) Kind() string { return "schoty_outbox_dispatch" }

func (dispatchArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{
		Queue: dispatchQueue, MaxAttempts: 12, UniqueOpts: river.UniqueOpts{ByArgs: true},
	}
}

// Writer uses an insert-only River client. It needs the caller's transaction
// rather than a pool, so an event cannot be committed without its dispatch job.
type Writer struct {
	client *river.Client[pgx.Tx]
}

func NewWriter() *Writer {
	client, err := river.NewClient(riverpgxv5.New(nil), &river.Config{})
	if err != nil {
		panic(fmt.Errorf("initialize transactional outbox writer: %w", err))
	}
	return &Writer{client: client}
}

func (w *Writer) Append(ctx context.Context, tx pgx.Tx, event sqlcdb.AppendTenantEventParams) error {
	seq, err := sqlcdb.New(tx).AppendTenantEvent(ctx, event)
	if err != nil {
		return err
	}
	_, err = w.client.InsertTx(ctx, tx, dispatchArgs{OrgID: event.OrgID, Seq: seq}, nil)
	return err
}

// NewQueue registers a bounded worker using the existing app role. River owns
// retries, abandoned-job rescue, and job retention.
func NewQueue(pool *pgxpool.Pool, log *slog.Logger, register ...func(*river.Config)) (*river.Client[pgx.Tx], error) {
	return NewNotifyingQueue(pool, log, nil, register...)
}

// NewNotifyingQueue also calls staged(org) after a staging transaction commits.
// The callback is only a wake-up hint for local subscribers; it must not block.
func NewNotifyingQueue(pool *pgxpool.Pool, log *slog.Logger, staged func(uuid.UUID), register ...func(*river.Config)) (*river.Client[pgx.Tx], error) {
	// Each fetch takes at most MaxWorkers jobs; River's default 100 ms cooldown between
	// fetches capped dispatch at about 20 events/s (P5-4 perf run).
	cfg := &river.Config{Logger: log, JobTimeout: 10 * time.Second, FetchCooldown: 10 * time.Millisecond, Workers: river.NewWorkers(),
		Queues: map[string]river.QueueConfig{dispatchQueue: {MaxWorkers: 2}}}
	river.AddWorker(cfg.Workers, &dispatchWorker{pool: pool, staged: staged})
	for _, hook := range register {
		hook(cfg)
	}
	return river.NewClient(riverpgxv5.New(pool), cfg)
}

type dispatchWorker struct {
	river.WorkerDefaults[dispatchArgs]
	pool   *pgxpool.Pool
	staged func(uuid.UUID)
}

func (w *dispatchWorker) Work(ctx context.Context, job *river.Job[dispatchArgs]) error {
	if job.Args.OrgID == uuid.Nil || job.Args.Seq <= 0 {
		return river.JobCancel(errors.New("invalid outbox job coordinates"))
	}

	err := db.InOrgTx(ctx, w.pool, job.Args.OrgID, func(tx pgx.Tx) error {
		q := sqlcdb.New(tx)
		// Positions must become visible in allocation order within this tenant.
		// This also coordinates with replay and application authorization changes.
		if _, err := q.LockOrganization(ctx, job.Args.OrgID); errors.Is(err, pgx.ErrNoRows) {
			return nil
		} else if err != nil {
			return err
		}
		return q.StageOutboxDispatch(ctx, sqlcdb.StageOutboxDispatchParams{OrgID: job.Args.OrgID, Seq: job.Args.Seq})
	})
	if err == nil && w.staged != nil {
		w.staged(job.Args.OrgID)
	}
	return err
}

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
	"schoty/internal/plugin"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/riverdriver/riverpgxv5"
)

const dispatchQueue = "outbox"

type dispatchArgs struct {
	WorkspaceID uuid.UUID `json:"workspace_id"`
	Seq         int64     `json:"seq"`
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
	return w.AppendBy(ctx, tx, uuid.Nil, event)
}

// AppendBy appends an event caused by actor. A plugin install receives no webhook for
// an event its own identity caused, so a plugin reacting to its own changes cannot loop.
func (w *Writer) AppendBy(ctx context.Context, tx pgx.Tx, actor uuid.UUID, event sqlcdb.AppendTenantEventParams) error {
	seq, err := sqlcdb.New(tx).AppendTenantEvent(ctx, event)
	if err != nil {
		return err
	}
	if _, err = w.client.InsertTx(ctx, tx, dispatchArgs{WorkspaceID: event.WorkspaceID, Seq: seq}, nil); err != nil {
		return err
	}
	if kind := plugin.WebhookEvent(event.Type); kind != "" {
		return w.queueWebhooks(ctx, tx, event.WorkspaceID, seq, kind, actor)
	}
	return nil
}

// MaxPluginBacklog is the most unfinished (pending or retrying) deliveries an install
// may have; later events are recorded dropped with reason backlog_full.
const MaxPluginBacklog = 1000

// queueWebhooks records one delivery per enabled install subscribed to the event whose
// identity has a grant on the event's project and did not cause it, and queues a job for
// each; the jobs run once this transaction commits (V6-2, ADR 0053). Access is checked
// again at delivery. An install whose backlog is full gets the delivery recorded dropped
// (no job), and an audit entry at most once an hour.
func (w *Writer) queueWebhooks(ctx context.Context, tx pgx.Tx, workspace uuid.UUID, seq int64, kind string, actor uuid.UUID) error {
	rows, err := tx.Query(ctx, `WITH e AS (
		SELECT e.workspace_id, e.event_id, e.occurred_at,
			CASE WHEN e.resource_type = 'issue' THEN e.resource_id ELSE c.issue_id END AS issue_id,
			CASE WHEN e.resource_type = 'comment' THEN e.resource_id END AS comment_id,
			coalesce(e.project_id, i.project_id) AS project_id
		FROM outbox_events e
		LEFT JOIN issue_comments c ON e.resource_type = 'comment' AND (c.workspace_id, c.id) = (e.workspace_id, e.resource_id)
		LEFT JOIN issues i ON (i.workspace_id, i.id) = (c.workspace_id, c.issue_id)
		WHERE e.workspace_id = $1 AND e.seq = $2 AND e.resource_type IN ('issue', 'comment')),
	target AS (
		SELECT e.*, p.id AS install_id, (SELECT count(*) FROM (SELECT FROM plugin_deliveries b WHERE b.workspace_id = p.workspace_id AND b.install_id = p.id
			AND b.status IN ('pending', 'retrying') LIMIT $5) n) >= $5 AS at_limit
		FROM e JOIN plugin_installs p ON p.workspace_id = e.workspace_id AND p.enabled AND p.uninstalled_at IS NULL AND $3 = ANY (p.events)
		WHERE p.user_id <> $4 AND EXISTS (SELECT FROM project_grants g WHERE g.workspace_id = e.workspace_id AND g.project_id = e.project_id AND g.user_id = p.user_id))
	INSERT INTO plugin_deliveries (workspace_id, install_id, event_type, event_id, occurred_at, project_id, issue_id, comment_id, status, drop_reason)
	SELECT workspace_id, install_id, $3, event_id, occurred_at, project_id, issue_id, comment_id,
		CASE WHEN at_limit THEN 'dropped' ELSE 'pending' END, CASE WHEN at_limit THEN 'backlog_full' END
	FROM target
	ON CONFLICT (install_id, event_id) DO NOTHING
	RETURNING id, install_id, status`, workspace, seq, kind, actor, MaxPluginBacklog)
	if err != nil {
		return err
	}
	type queued struct {
		ID, Install uuid.UUID
		Status      string
	}
	out, err := pgx.CollectRows(rows, pgx.RowToStructByPos[queued])
	if err != nil {
		return err
	}
	var full []uuid.UUID
	for _, d := range out {
		if d.Status != "pending" {
			full = append(full, d.Install)
			continue
		}
		if _, err := w.client.InsertTx(ctx, tx, plugin.DeliveryArgs{Workspace: workspace, Delivery: d.ID}, nil); err != nil {
			return err
		}
	}
	if len(full) == 0 {
		return nil
	}
	_, err = tx.Exec(ctx, `WITH marked AS (
		UPDATE plugin_installs SET backlog_full_at = now() WHERE workspace_id = $1 AND id = ANY ($2)
			AND (backlog_full_at IS NULL OR backlog_full_at < now() - interval '1 hour') RETURNING id)
	INSERT INTO audit_events (workspace_id, action, target_type, target_id, details)
	SELECT $1, 'plugin.deliveries_dropped', 'plugin_install', id::text, jsonb_build_object('reason', 'backlog_full', 'limit', $3::int) FROM marked`,
		workspace, full, MaxPluginBacklog)
	return err
}

// NewQueue registers a bounded worker using the existing app role. River owns
// retries, abandoned-job rescue, and job retention.
func NewQueue(pool *pgxpool.Pool, log *slog.Logger, register ...func(*river.Config)) (*river.Client[pgx.Tx], error) {
	return NewNotifyingQueue(pool, log, nil, register...)
}

// queueConfig is the app's River client configuration.
func queueConfig(log *slog.Logger) *river.Config {
	// Each fetch takes at most MaxWorkers jobs; River's default 100 ms cooldown between
	// fetches capped dispatch at about 20 events/s (P5-4 perf run).
	return &river.Config{Logger: log, JobTimeout: 10 * time.Second, FetchCooldown: 10 * time.Millisecond, Workers: river.NewWorkers(),
		Queues: map[string]river.QueueConfig{dispatchQueue: {MaxWorkers: 2}},
		// The app connects as schoty_app, which may not REINDEX the queue's tables (they belong to
		// the migration role): River's nightly reindex only logged seven permission errors (A02-12).
		// An empty list keeps the reindexer idle; docs/09-operations.md has the manual REINDEX.
		ReindexerIndexNames: []string{}}
}

// NewNotifyingQueue also calls staged(workspace) after a staging transaction commits.
// The callback is only a wake-up hint for local subscribers; it must not block.
func NewNotifyingQueue(pool *pgxpool.Pool, log *slog.Logger, staged func(uuid.UUID), register ...func(*river.Config)) (*river.Client[pgx.Tx], error) {
	cfg := queueConfig(log)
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
	if job.Args.WorkspaceID == uuid.Nil || job.Args.Seq <= 0 {
		return river.JobCancel(errors.New("invalid outbox job coordinates"))
	}

	err := db.InWorkspaceTx(ctx, w.pool, job.Args.WorkspaceID, func(tx pgx.Tx) error {
		q := sqlcdb.New(tx)
		// Positions must become visible in allocation order within this tenant.
		// This also coordinates with replay and application authorization changes.
		if _, err := q.LockWorkspace(ctx, job.Args.WorkspaceID); errors.Is(err, pgx.ErrNoRows) {
			return nil
		} else if err != nil {
			return err
		}
		return q.StageOutboxDispatch(ctx, sqlcdb.StageOutboxDispatchParams{WorkspaceID: job.Args.WorkspaceID, Seq: job.Args.Seq})
	})
	// A soft-deleted workspace cannot be scoped, so its events (workspace.deleted among them)
	// stay unstaged; restoring the workspace stages them (tenancy.RestoreWorkspace). Its
	// subscribers are woken all the same: their next access check fails and their streams end
	// at once, not at the next heartbeat (ADR 0098).
	if (err == nil || errors.Is(err, db.ErrWorkspaceDeleted)) && w.staged != nil {
		w.staged(job.Args.WorkspaceID)
	}
	if errors.Is(err, db.ErrWorkspaceDeleted) {
		return nil // retrying cannot help while the workspace is deleted (QA A13-2)
	}
	return err
}

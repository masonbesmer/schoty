package tenancy

import (
	"context"
	"encoding/json"
	"time"

	"schoty/internal/db/sqlcdb"

	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"
)

// RemoveImportPlaceholders deletes accounts an import made that no workspace needs any more (ADR 0181), at most 100 a
// run: a purge that left more than that is finished here. A run that removed some leaves an instance audit event.
func (s *Service) RemoveImportPlaceholders(ctx context.Context) (int32, error) {
	var removed int32
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		q := s.tenantTx(tx)
		var err error
		if removed, err = q.PurgeImportPlaceholders(ctx); err != nil || removed == 0 {
			return err
		}
		details, err := json.Marshal(map[string]any{"placeholderAccounts": removed})
		if err != nil {
			return err
		}
		return q.InsertAudit(ctx, sqlcdb.InsertAuditParams{Action: "import_accounts.removed", Details: details})
	})
	return removed, err
}

type importCleanupArgs struct{}

func (importCleanupArgs) Kind() string { return "schoty_import_cleanup" }

type importCleanupWorker struct {
	river.WorkerDefaults[importCleanupArgs]
	s *Service
}

func (w *importCleanupWorker) Work(ctx context.Context, _ *river.Job[importCleanupArgs]) error {
	_, err := w.s.RemoveImportPlaceholders(ctx)
	return err
}

// RegisterImportCleanup adds a 10-minute tick that removes leftover import accounts.
func (s *Service) RegisterImportCleanup(cfg *river.Config) {
	river.AddWorker(cfg.Workers, &importCleanupWorker{s: s})
	cfg.Queues["import_cleanup"] = river.QueueConfig{MaxWorkers: 1}
	cfg.PeriodicJobs = append(cfg.PeriodicJobs, river.NewPeriodicJob(river.PeriodicInterval(10*time.Minute), func() (river.JobArgs, *river.InsertOpts) {
		return importCleanupArgs{}, &river.InsertOpts{Queue: "import_cleanup", MaxAttempts: 1, UniqueOpts: river.UniqueOpts{ByState: []rivertype.JobState{
			rivertype.JobStateAvailable, rivertype.JobStatePending, rivertype.JobStateRunning, rivertype.JobStateRetryable, rivertype.JobStateScheduled}}}
	}, &river.PeriodicJobOpts{RunOnStart: true}))
}

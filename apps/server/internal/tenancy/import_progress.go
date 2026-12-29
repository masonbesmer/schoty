package tenancy

import (
	"context"
	"errors"
	"time"

	"schoty/internal/api"
	"schoty/internal/db"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Import progress (ADR 0211): a CSV preview, a CSV import or a workspace import sent with a Progress-Key records how far it has
// come in import_progress, from a second connection beside the import's own transaction, so that the person who started it can
// read it while that transaction runs. The import stays one transaction: progress never commits anything of it, and a progress
// write that fails only stops the reports, never the import.

// Import kinds and phases as stored and as the API names them.
const (
	progressCSVPreview      = "csv_preview"
	progressCSVImport       = "csv_import"
	progressWorkspaceImport = "workspace_import"

	phaseReading   = "reading"
	phaseRows      = "rows"
	phaseFiles     = "files"
	phaseFinishing = "finishing"
)

// progressInterval is the least time between two reports of one import within a phase: often enough for a bar that moves
// (the Doherty threshold), seldom enough that the reports cost the import nothing noticeable.
var progressInterval = 200 * time.Millisecond

// progressKeep is how long a finished import's progress can still be read.
const progressKeep = 24 * time.Hour

// importProgress reports one import's progress. The zero value (no key) reports nothing.
type importProgress struct {
	s         *Service
	user      uuid.UUID
	workspace *uuid.UUID // nil for a workspace import
	key       string
	kind      string
	phase     string
	done      int
	total     int
	last      time.Time
	off       bool
}

// ValidProgressKey reports whether a Progress-Key can name an import's progress.
func ValidProgressKey(key string) bool { return requestKeyPattern.MatchString(key) }

// startProgress begins the reports of an import the caller is authorized for. A nil key reports nothing; a key that does not
// fit the pattern is refused before the import starts.
func (s *Service) startProgress(ctx context.Context, user uuid.UUID, workspace *uuid.UUID, key *string, kind string) (*importProgress, error) {
	p := &importProgress{s: s, user: user, workspace: workspace, kind: kind, phase: phaseReading, off: key == nil}
	if key == nil {
		return p, nil
	}
	if !requestKeyPattern.MatchString(*key) {
		return p, IssueFieldError{Field: "Progress-Key", Code: "invalid"}
	}
	p.key = *key
	p.write(ctx, "running", true)
	return p, nil
}

// step reports that the import is at done of total in phase. Within a phase it writes at most once per progressInterval,
// and always when the phase changes or the phase's last item is done. done never goes down.
func (p *importProgress) step(ctx context.Context, phase string, done, total int) {
	if p == nil || p.off {
		return
	}
	done = max(done, p.done)
	total = max(total, done)
	changed := phase != p.phase
	p.phase, p.done, p.total = phase, done, total
	if changed || done == total || time.Since(p.last) >= progressInterval {
		p.write(ctx, "running", false)
	}
}

// finish records how the import ended. A failed import keeps its count where it stopped; a successful one reaches its total.
// It is written even when the request's context has ended, so a cancelled import is reported failed.
func (p *importProgress) finish(ctx context.Context, ok bool) {
	if p == nil || p.key == "" {
		return
	}
	state := "failed"
	if ok {
		state, p.done = "succeeded", p.total
	}
	p.off = false
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	p.write(ctx, state, false)
}

func (p *importProgress) write(ctx context.Context, state string, first bool) {
	err := p.exec(ctx, func(tx pgx.Tx) error {
		if first {
			// Finished imports are kept a day; a new one clears this caller's older ones (and, unscoped, other old workspace imports).
			if _, err := tx.Exec(ctx, `DELETE FROM import_progress WHERE updated_at < statement_timestamp() - make_interval(secs => $1)`,
				progressKeep.Seconds()); err != nil {
				return err
			}
		}
		_, err := tx.Exec(ctx, `INSERT INTO import_progress (user_id, progress_key, workspace_id, kind, phase, done, total, state)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
			ON CONFLICT (user_id, progress_key) DO UPDATE SET workspace_id = excluded.workspace_id, kind = excluded.kind, phase = excluded.phase,
			  done = excluded.done, total = excluded.total, state = excluded.state, updated_at = statement_timestamp()`,
			p.user, p.key, p.workspace, p.kind, p.phase, p.done, p.total, state)
		return err
	})
	p.last = time.Now()
	if err != nil {
		// Reports are a courtesy: the import goes on without them.
		p.off = true
	}
}

// exec runs fn in a short transaction of its own, scoped to the import's workspace when it has one.
func (p *importProgress) exec(ctx context.Context, fn func(pgx.Tx) error) error {
	if p.workspace != nil {
		return db.InWorkspaceTx(ctx, p.s.pool, *p.workspace, fn)
	}
	return pgx.BeginFunc(ctx, p.s.pool, fn)
}

// ImportProgress is how far an import has come (ADR 0211).
type ImportProgress = api.ImportProgress

func scanProgress(row pgx.Row) (ImportProgress, error) {
	var out ImportProgress
	var kind, phase, state string
	var done, total int32
	err := row.Scan(&kind, &phase, &done, &total, &state, &out.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return out, ErrNotFound
	}
	out.Kind, out.Phase, out.State = api.ImportProgressKind(kind), api.ImportProgressPhase(phase), api.ImportProgressState(state)
	out.Done, out.Total = done, total
	return out, err
}

// CSVImportProgress returns the progress of the caller's own CSV preview or import in a workspace they belong to. Another
// person's, another workspace's and an unknown key are all not found.
func (s *Service) CSVImportProgress(ctx context.Context, actor, workspace uuid.UUID, key string) (ImportProgress, error) {
	var out ImportProgress
	if !requestKeyPattern.MatchString(key) {
		return out, ErrNotFound
	}
	if workspace == uuid.Nil {
		return out, ErrNotFound
	}
	// The membership is checked without the shared workspace lock that other reads take: the import holds the workspace's
	// write lock until it ends, and its progress has to be readable meanwhile. Only counts the caller wrote are read.
	err := s.inWorkspaceTx(ctx, workspace, func(q *tenantTx) error {
		if _, err := getWorkspace(ctx, q, actor, workspace); err != nil {
			return err
		}
		var err error
		out, err = scanProgress(q.tx.QueryRow(ctx, `SELECT kind, phase, done, total, state, updated_at FROM import_progress
			WHERE user_id = $1 AND progress_key = $2 AND workspace_id = $3 AND kind IN ('csv_preview', 'csv_import')`, actor, key, workspace))
		return err
	})
	return out, err
}

// WorkspaceImportProgress returns the progress of the caller's own workspace import; only instance administrators import.
func (s *Service) WorkspaceImportProgress(ctx context.Context, actor uuid.UUID, key string) (ImportProgress, error) {
	if ok, err := s.IsInstanceAdmin(ctx, actor); err != nil {
		return ImportProgress{}, err
	} else if !ok || !requestKeyPattern.MatchString(key) {
		return ImportProgress{}, ErrNotFound
	}
	return scanProgress(s.pool.QueryRow(ctx, `SELECT kind, phase, done, total, state, updated_at FROM import_progress
		WHERE user_id = $1 AND progress_key = $2 AND workspace_id IS NULL AND kind = 'workspace_import'`, actor, key))
}

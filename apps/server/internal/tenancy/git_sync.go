package tenancy

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"schoty/internal/api"
	"schoty/internal/db"
	"schoty/internal/db/sqlcdb"
	"schoty/internal/git"
	"schoty/internal/git/github"
	"schoty/internal/git/gitlab"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"
)

// applyLink records a normalized Git host object against issues and returns the issues
// whose links changed. Existing links to the same object are refreshed; issue keys
// link only issues in projects mapped to this repository.
func applyLink(ctx context.Context, q *tenantTx, conn gitConnection, repository uuid.UUID, l git.Link) ([]uuid.UUID, error) {
	workspace := conn.WorkspaceID
	if l.Kind == "check" {
		changed, err := storeChecks(ctx, q, workspace, repository, l.HeadSHA, l.Checks, false)
		return mapKeys(changed), err
	}
	if l.Kind == "commit" && len(l.RemoteID) != 40 || l.Kind == "pull_request" && l.RemoteID == "" || !conn.remoteURL(l.URL) {
		return nil, nil
	}
	targets, err := linkedIssues(ctx, q, workspace, `repository_id = $2 AND kind = $3 AND remote_id = $4`, repository, l.Kind, l.RemoteID)
	if err != nil {
		return nil, err
	}
	for _, key := range l.IssueKeys {
		prefix, n, _ := strings.Cut(key, "-")
		number, err := strconv.ParseInt(n, 10, 64)
		if err != nil {
			continue
		}
		var issue uuid.UUID
		err = q.tx.QueryRow(ctx, `SELECT a.issue_id FROM issue_aliases a
			JOIN issues i ON (i.workspace_id, i.id) = (a.workspace_id, a.issue_id)
			JOIN project_repositories m ON (m.workspace_id, m.project_id) = (i.workspace_id, i.project_id) AND m.repository_id = $4
			WHERE a.workspace_id = $1 AND a.prefix = $2 AND a.number = $3 AND i.deleted_at IS NULL`, workspace, prefix, number, repository).Scan(&issue)
		if errors.Is(err, pgx.ErrNoRows) {
			continue
		} else if err != nil {
			return nil, err
		}
		if !slices.Contains(targets, issue) {
			targets = append(targets, issue)
		}
	}
	changed := targets[:0]
	for _, issue := range targets {
		id, err := upsertLink(ctx, q, workspace, issue, repository, l, "key", nil)
		if err != nil {
			return nil, err
		}
		if id != uuid.Nil {
			changed = append(changed, issue)
		}
	}
	return changed, nil
}

func mapKeys[K comparable, V any](m map[K]V) []K {
	out := make([]K, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	return out
}

func repositoryByProviderID(ctx context.Context, q *tenantTx, workspace, connection uuid.UUID, providerID int64) (uuid.UUID, bool, error) {
	var id uuid.UUID
	err := q.tx.QueryRow(ctx, `SELECT id FROM git_repositories WHERE workspace_id = $1 AND connection_id = $2 AND provider_repo_id = $3`,
		workspace, connection, providerID).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return id, false, nil
	}
	return id, err == nil, err
}

// Webhook outcomes the HTTP layer maps to status codes.
var (
	ErrWebhookSignature = errors.New("git: webhook signature invalid")
	ErrWebhookMalformed = errors.New("git: webhook malformed")
)

// HandleGitWebhook verifies and applies one delivery in a single transaction. Replays,
// paused connections, unknown repositories, and unsupported events are acknowledged
// without effect. Unknown connections are ErrNotFound.
func (s *Service) HandleGitWebhook(ctx context.Context, workspace, connection uuid.UUID, h http.Header, body []byte) error {
	if s.git == nil {
		return ErrNotFound
	}
	return db.InWorkspaceTx(ctx, s.pool, workspace, func(tx pgx.Tx) error {
		q := s.tenantTx(tx)
		c, err := scanConnection(tx.QueryRow(ctx, `SELECT `+connectionColumns+` FROM git_connections WHERE workspace_id = $1 AND id = $2`, workspace, connection))
		if err != nil {
			return err
		}
		secret, err := s.git.open(c.WebhookSecret, webhookAAD(workspace, connection))
		if err != nil {
			return err
		}
		deliveryID, normalize, err := parseDelivery(c.Provider, secret, h, body)
		switch {
		case errors.Is(err, ErrWebhookSignature):
			return err
		case err != nil:
			return ErrWebhookMalformed
		case c.Paused:
			return nil
		}
		tag, err := tx.Exec(ctx, `INSERT INTO git_deliveries (workspace_id, connection_id, delivery_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
			workspace, connection, deliveryID)
		if err != nil || tag.RowsAffected() == 0 {
			return err // replay: already processed
		}
		links, err := normalize()
		if errors.Is(err, github.ErrUnsupported) || errors.Is(err, gitlab.ErrUnsupported) {
			return nil
		} else if err != nil {
			return ErrWebhookMalformed
		}
		var changed []uuid.UUID
		for _, l := range links {
			repo, ok, err := repositoryByProviderID(ctx, q, workspace, connection, l.RepoID)
			if err != nil {
				return err
			}
			if !ok {
				continue
			}
			issues, err := applyLink(ctx, q, c, repo, l)
			if err != nil {
				return err
			}
			changed = appendNew(changed, issues...)
		}
		return linksChanged(ctx, q, workspace, changed...)
	})
}

// parseDelivery verifies a delivery with the provider's scheme (GitHub HMAC signature,
// GitLab secret token) and returns its dedup id and a normalizer.
func parseDelivery(provider string, secret []byte, h http.Header, body []byte) (string, func() ([]git.Link, error), error) {
	if provider == "gitlab" {
		d, err := gitlab.ParseRequest(secret, h, body)
		if errors.Is(err, gitlab.ErrSignature) {
			return "", nil, ErrWebhookSignature
		}
		return d.DeliveryID, func() ([]git.Link, error) { return gitlab.Normalize(d) }, err
	}
	d, err := github.ParseRequest(secret, h, body)
	if errors.Is(err, github.ErrSignature) {
		return "", nil, ErrWebhookSignature
	}
	return d.DeliveryID, func() ([]git.Link, error) { return github.Normalize(d) }, err
}

func appendNew(list []uuid.UUID, ids ...uuid.UUID) []uuid.UUID {
	for _, id := range ids {
		if !slices.Contains(list, id) {
			list = append(list, id)
		}
	}
	return list
}

// --- polling ---

type pollTarget struct {
	conn                   gitConnection
	repoID                 uuid.UUID
	providerID             int64
	pullsETag, commitsETag *string
	commitsSince           *time.Time
	shas                   []string
}

// PollGitRepositories polls up to 20 due repositories. It runs in the background job
// as the app role; each repository is read and written inside its own workspace scope.
func (s *Service) PollGitRepositories(ctx context.Context) error {
	if s.git == nil {
		return nil
	}
	rows, err := s.pool.Query(ctx, `SELECT workspace_id, id FROM due_git_repositories(20)`)
	if err != nil {
		return err
	}
	type due struct{ workspace, id uuid.UUID }
	list, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (due, error) {
		var d due
		return d, r.Scan(&d.workspace, &d.id)
	})
	if err != nil {
		return err
	}
	var errs []error
	for _, d := range list {
		if err := s.pollRepository(ctx, d.workspace, d.id); err != nil {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}

func (s *Service) pollRepository(ctx context.Context, workspace, id uuid.UUID) error {
	var t pollTarget
	err := db.InWorkspaceTx(ctx, s.pool, workspace, func(tx pgx.Tx) error {
		var connID uuid.UUID
		if err := tx.QueryRow(ctx, `UPDATE git_repositories r SET next_poll_at = now() + make_interval(secs => c.poll_interval_seconds)
			FROM git_connections c WHERE (c.workspace_id, c.id) = (r.workspace_id, r.connection_id) AND r.workspace_id = $1 AND r.id = $2 AND NOT c.paused
			RETURNING r.connection_id, r.provider_repo_id, r.pulls_etag, r.commits_etag, r.commits_since`, workspace, id).
			Scan(&connID, &t.providerID, &t.pullsETag, &t.commitsETag, &t.commitsSince); err != nil {
			return err
		}
		var err error
		if t.conn, err = scanConnection(tx.QueryRow(ctx, `SELECT `+connectionColumns+` FROM git_connections WHERE workspace_id = $1 AND id = $2`, workspace, connID)); err != nil {
			return err
		}
		// CI for open pull requests and recent commits; bounded per poll.
		rows, err := tx.Query(ctx, `SELECT DISTINCT head_sha FROM git_links WHERE workspace_id = $1 AND repository_id = $2 AND head_sha IS NOT NULL
			AND (state IN ('open', 'draft') OR (kind = 'commit' AND created_at > now() - interval '1 day') OR ci_status = 'pending') LIMIT 20`, workspace, id)
		if err != nil {
			return err
		}
		t.shas, err = pgx.CollectRows(rows, pgx.RowTo[string])
		return err
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil // paused or removed meanwhile
	} else if err != nil {
		return err
	}
	t.repoID = id
	pulls, commits, ci, etags, pollErr := s.fetchRepository(ctx, &t)
	return db.InWorkspaceTx(ctx, s.pool, workspace, func(tx pgx.Tx) error {
		q := s.tenantTx(tx)
		if pollErr != nil {
			msg := pollErrorText(pollErr)
			slog.Warn("git poll failed", "workspace", workspace, "repository", id, "err", pollErr)
			var rl GitRateLimited
			var until *time.Time
			if errors.As(pollErr, &rl) {
				until = &rl.Until
			}
			_, err := tx.Exec(ctx, `UPDATE git_repositories SET last_error = $3, rate_limited_until = $4,
				next_poll_at = GREATEST(next_poll_at, COALESCE($4, next_poll_at)) WHERE workspace_id = $1 AND id = $2`, workspace, id, msg, until)
			if err == nil {
				_, err = tx.Exec(ctx, `UPDATE git_connections SET last_error = $3 WHERE workspace_id = $1 AND id = $2`, workspace, t.conn.ID, msg)
			}
			return err
		}
		var changed []uuid.UUID
		since := t.commitsSince
		for _, l := range append(pulls, commits...) {
			issues, err := applyLink(ctx, q, t.conn, id, l)
			if err != nil {
				return err
			}
			changed = appendNew(changed, issues...)
			if l.Kind == "commit" && (since == nil || l.UpdatedAt.After(*since)) {
				at := l.UpdatedAt
				since = &at
			}
		}
		for sha, checks := range ci {
			issues, err := storeChecks(ctx, q, workspace, id, sha, checks, true)
			if err != nil {
				return err
			}
			changed = appendNew(changed, mapKeys(issues)...)
		}
		if _, err := tx.Exec(ctx, `UPDATE git_repositories SET pulls_etag = $3, commits_etag = $4, commits_since = $5, last_polled_at = now(),
			last_error = NULL, rate_limited_until = NULL WHERE workspace_id = $1 AND id = $2`, workspace, id, etags[0], etags[1], since); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE git_connections SET last_ok_at = now(), last_error = NULL WHERE workspace_id = $1 AND id = $2`, workspace, t.conn.ID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM git_deliveries WHERE workspace_id = $1 AND received_at < now() - interval '7 days'`, workspace); err != nil {
			return err
		}
		return linksChanged(ctx, q, workspace, changed...)
	})
}

// pollErrorText is what workspace admins see; details that could reveal the
// server's network (resolved addresses, internal names) stay in the server log.
func pollErrorText(err error) string {
	var rl GitRateLimited
	switch {
	case errors.As(err, &rl):
		return "The Git host's rate limit was reached; polling resumes after it resets."
	case errors.Is(err, ErrGitCredential):
		return "The Git host rejected the credential."
	case errors.Is(err, ErrGitRemote):
		return "The repository was not found or is no longer readable with this connection."
	case errors.Is(err, ErrGitTLS):
		return "The Git host's certificate is not trusted by this server (see SCHOTY_GIT_CA_FILE)."
	case errors.Is(err, ErrGitHostRefused), errors.Is(err, git.ErrNonPublic):
		return "The Git host resolves to a non-public address that this server does not allow."
	}
	return "The Git host could not be reached or returned an error."
}

// fetchRepository makes the host calls for one poll outside any transaction.
func (s *Service) fetchRepository(ctx context.Context, t *pollTarget) (pulls, commits []git.Link, ci map[string][]git.Check, etags [2]*string, err error) {
	gc, err := s.git.client(t.conn)
	if err != nil {
		return nil, nil, nil, etags, err
	}
	deref := func(p *string) string {
		if p == nil {
			return ""
		}
		return *p
	}
	pulls, pe, err := gc.RecentPulls(ctx, t.providerID, deref(t.pullsETag))
	if err != nil {
		return nil, nil, nil, etags, gitRemoteError(err)
	}
	since := time.Now().Add(-7 * 24 * time.Hour)
	if t.commitsSince != nil {
		since = *t.commitsSince
	}
	commits, ce, err := gc.RecentCommits(ctx, t.providerID, since, deref(t.commitsETag))
	if err != nil {
		return nil, nil, nil, etags, gitRemoteError(err)
	}
	ci = map[string][]git.Check{}
	for _, sha := range t.shas {
		checks, err := gc.Checks(ctx, t.providerID, sha)
		if err != nil {
			return nil, nil, nil, etags, gitRemoteError(err)
		}
		ci[sha] = checks
	}
	return pulls, commits, ci, [2]*string{&pe, &ce}, nil
}

// RefreshIssueGitLinks re-reads a readable issue's links from the host now.
func (s *Service) RefreshIssueGitLinks(ctx context.Context, actor, workspace, issue uuid.UUID) ([]api.GitLink, error) {
	if s.git == nil {
		return nil, ErrGitUnavailable
	}
	if !s.git.refresh.Allow(actor.String()) {
		return nil, ErrGitRefreshBusy
	}
	type target struct {
		repo       uuid.UUID
		providerID int64
		kind       string
		remoteID   string
		conn       gitConnection
	}
	var targets []target
	err := s.inCollaboration(ctx, actor, workspace, issue, false, func(m issueMutation, _ sqlcdb.Issue, _ Project) error {
		rows, err := m.q.tx.Query(ctx, `SELECT l.repository_id, r.provider_repo_id, l.kind, l.remote_id, r.connection_id
			FROM git_links l JOIN git_repositories r ON (r.workspace_id, r.id) = (l.workspace_id, l.repository_id)
			WHERE l.workspace_id = $1 AND l.issue_id = $2`, workspace, issue)
		if err != nil {
			return err
		}
		type row struct {
			target
			connID uuid.UUID
		}
		list, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (row, error) {
			var x row
			return x, r.Scan(&x.repo, &x.providerID, &x.kind, &x.remoteID, &x.connID)
		})
		if err != nil {
			return err
		}
		for _, x := range list {
			if x.conn, err = scanConnection(m.q.tx.QueryRow(ctx, `SELECT `+connectionColumns+` FROM git_connections WHERE workspace_id = $1 AND id = $2`, workspace, x.connID)); err != nil {
				return err
			}
			targets = append(targets, x.target)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	type fetched struct {
		repo uuid.UUID
		link git.Link
	}
	var fresh []fetched
	for _, t := range targets {
		if t.conn.Paused || t.kind == "branch" {
			continue // branches are created by Schoty and not re-read
		}
		gc, err := s.git.client(t.conn)
		if err != nil {
			return nil, err
		}
		var l git.Link
		if t.kind == "pull_request" {
			n, _ := strconv.ParseInt(t.remoteID, 10, 64)
			l, err = gc.PullRequest(ctx, t.providerID, n)
		} else {
			l, err = gc.Commit(ctx, t.providerID, t.remoteID)
		}
		var rl GitRateLimited
		if err = gitRemoteError(err); errors.As(err, &rl) {
			break // keep cached values; refreshedAt shows their age
		} else if errors.Is(err, ErrGitRemote) {
			continue // deleted or no longer readable: keep the cached link
		} else if err != nil {
			return nil, err
		}
		if !t.conn.remoteURL(l.URL) {
			continue
		}
		if l.Checks, err = gc.Checks(ctx, t.providerID, l.HeadSHA); err != nil {
			if err = gitRemoteError(err); errors.As(err, &rl) {
				break
			}
			return nil, err
		}
		l.CIStatus = git.CombineChecks(l.Checks)
		fresh = append(fresh, fetched{t.repo, l})
	}
	var out []api.GitLink
	err = s.inCollaboration(ctx, actor, workspace, issue, true, func(m issueMutation, _ sqlcdb.Issue, _ Project) error {
		for _, f := range fresh {
			if _, err := upsertLink(ctx, m.q, workspace, issue, f.repo, f.link, "key", nil); err != nil {
				return err
			}
			if _, err := storeChecks(ctx, m.q, workspace, f.repo, f.link.HeadSHA, f.link.Checks, true); err != nil {
				return err
			}
		}
		if len(fresh) > 0 {
			if err := linksChanged(ctx, m.q, workspace, issue); err != nil {
				return err
			}
		}
		var err error
		out, err = issueLinks(ctx, m.q, workspace, issue)
		return err
	})
	return out, err
}

// DeleteIssueGitLink removes a link in Schoty; the host is not changed.
func (s *Service) DeleteIssueGitLink(ctx context.Context, actor, workspace, issue, link uuid.UUID, meta AuditMeta) error {
	return s.inCollaboration(ctx, actor, workspace, issue, true, func(m issueMutation, _ sqlcdb.Issue, project Project) error {
		if !project.Policy.CanMutateIssues() {
			return ErrForbidden
		}
		// The removed object is remembered, so the issue-key match does not link it again (QA A11-2).
		var removed int
		err := m.q.tx.QueryRow(ctx, `WITH gone AS (
				DELETE FROM git_links WHERE workspace_id = $1 AND issue_id = $2 AND id = $3 RETURNING workspace_id, issue_id, repository_id, kind, remote_id),
			kept AS (INSERT INTO git_link_dismissals (workspace_id, issue_id, repository_id, kind, remote_id) SELECT * FROM gone ON CONFLICT DO NOTHING)
			SELECT count(*) FROM gone`, workspace, issue, link).Scan(&removed)
		if err != nil {
			return err
		}
		if removed == 0 {
			return ErrNotFound
		}
		if err := linksChanged(ctx, m.q, workspace, issue); err != nil {
			return err
		}
		return gitAudit(ctx, m.q, actor, meta, workspace, "issue.git_unlinked", "issue", issue, map[string]any{"link_id": link})
	})
}

// --- background job ---

type gitPollArgs struct{}

func (gitPollArgs) Kind() string { return "schoty_git_poll" }

type gitPollWorker struct {
	river.WorkerDefaults[gitPollArgs]
	s *Service
}

func (*gitPollWorker) Timeout(*river.Job[gitPollArgs]) time.Duration { return 10 * time.Minute }

func (w *gitPollWorker) Work(ctx context.Context, _ *river.Job[gitPollArgs]) error {
	return w.s.PollGitRepositories(ctx)
}

// RegisterGitPolling adds a one-minute tick that polls due repositories, one at a time.
func (s *Service) RegisterGitPolling(cfg *river.Config) {
	river.AddWorker(cfg.Workers, &gitPollWorker{s: s})
	cfg.Queues["git"] = river.QueueConfig{MaxWorkers: 1}
	cfg.PeriodicJobs = append(cfg.PeriodicJobs, river.NewPeriodicJob(river.PeriodicInterval(time.Minute), func() (river.JobArgs, *river.InsertOpts) {
		return gitPollArgs{}, &river.InsertOpts{Queue: "git", MaxAttempts: 1, UniqueOpts: river.UniqueOpts{ByState: []rivertype.JobState{
			rivertype.JobStateAvailable, rivertype.JobStatePending, rivertype.JobStateRunning, rivertype.JobStateRetryable, rivertype.JobStateScheduled}}}
	}, &river.PeriodicJobOpts{RunOnStart: true}))
}

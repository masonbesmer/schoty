package tenancy

import (
	"context"
	"net/url"
	"time"

	"schoty/internal/api"
	"schoty/internal/automation"
	"schoty/internal/git"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// safeCheckURL keeps https URLs without credentials; CI systems may live on other hosts.
func safeCheckURL(raw string) *string {
	u, err := url.Parse(raw)
	if raw == "" || len(raw) > 2000 || err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil {
		return nil
	}
	return &raw
}

// storeChecks records checks for a commit and recomputes the combined CI status of every
// link at that commit. A check never replaces a newer one with the same name (webhooks may
// arrive late or be replayed). complete means checks is the host's full current list, so
// stored checks it no longer contains are removed. It returns the issues whose combined
// status changed, with the new status.
func storeChecks(ctx context.Context, q *tenantTx, workspace, repository uuid.UUID, sha string, checks []git.Check, complete bool) (map[uuid.UUID]string, error) {
	if len(sha) != 40 {
		return nil, nil
	}
	now := time.Now()
	var names []string
	for _, c := range checks {
		if c.Name == "" || c.Status == "" {
			continue
		}
		at := c.UpdatedAt
		if at.IsZero() || at.After(now) {
			at = now
		}
		names = append(names, c.Name)
		if _, err := q.tx.Exec(ctx, `INSERT INTO git_checks (workspace_id, repository_id, head_sha, name, status, url, updated_at)
			SELECT $1, $2, $3, $4, $5, $6, $7
			WHERE (SELECT count(*) FROM git_checks WHERE workspace_id = $1 AND repository_id = $2 AND head_sha = $3) < $8
			   OR EXISTS (SELECT 1 FROM git_checks WHERE workspace_id = $1 AND repository_id = $2 AND head_sha = $3 AND name = $4)
			ON CONFLICT (workspace_id, repository_id, head_sha, name) DO UPDATE SET status = EXCLUDED.status, url = EXCLUDED.url,
				updated_at = EXCLUDED.updated_at WHERE git_checks.updated_at <= EXCLUDED.updated_at`,
			workspace, repository, sha, git.Truncate(c.Name, 200), c.Status, safeCheckURL(c.URL), at, git.MaxChecks); err != nil {
			return nil, err
		}
	}
	if complete {
		if _, err := q.tx.Exec(ctx, `DELETE FROM git_checks WHERE workspace_id = $1 AND repository_id = $2 AND head_sha = $3
			AND NOT (name = ANY($4)) AND updated_at <= $5`, workspace, repository, sha, names, now); err != nil {
			return nil, err
		}
	}
	rows, err := q.tx.Query(ctx, `SELECT status FROM git_checks WHERE workspace_id = $1 AND repository_id = $2 AND head_sha = $3`, workspace, repository, sha)
	if err != nil {
		return nil, err
	}
	states, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return nil, err
	}
	combined := git.CombineCI(states...)
	var status *string
	if combined != "" {
		status = &combined
	}
	rows, err = q.tx.Query(ctx, `UPDATE git_links SET ci_status = $4, ci_updated_at = now(), refreshed_at = now()
		WHERE workspace_id = $1 AND repository_id = $2 AND head_sha = $3 AND ci_status IS DISTINCT FROM $4 RETURNING issue_id`,
		workspace, repository, sha, status)
	if err != nil {
		return nil, err
	}
	issues, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
	if err != nil {
		return nil, err
	}
	changed := map[uuid.UUID]string{}
	for _, id := range issues {
		changed[id] = combined
		if combined != "" {
			if err := matchAutomations(ctx, q, workspace, nil, automation.GitCI, id, combined); err != nil {
				return nil, err
			}
		}
	}
	if len(checks) > 0 {
		// Touch ci_updated_at even when the combined status is unchanged: it shows freshness.
		_, err = q.tx.Exec(ctx, `UPDATE git_links SET ci_updated_at = now() WHERE workspace_id = $1 AND repository_id = $2 AND head_sha = $3`, workspace, repository, sha)
	}
	return changed, err
}

// linkChecks loads the stored checks of the given links' commits.
func linkChecks(ctx context.Context, q *tenantTx, workspace uuid.UUID, links []api.GitLink) error {
	for i := range links {
		l := &links[i]
		l.Checks = []api.GitCheck{}
		if l.HeadSha == nil {
			continue
		}
		rows, err := q.tx.Query(ctx, `SELECT name, status, url, updated_at FROM git_checks
			WHERE workspace_id = $1 AND repository_id = $2 AND head_sha = $3 ORDER BY name`, workspace, l.RepositoryId, *l.HeadSha)
		if err != nil {
			return err
		}
		checks, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (api.GitCheck, error) {
			var c api.GitCheck
			var status string
			err := r.Scan(&c.Name, &status, &c.Url, &c.UpdatedAt)
			c.Status = api.GitCheckStatus(status)
			return c, err
		})
		if err != nil {
			return err
		}
		l.Checks = checks
	}
	return nil
}

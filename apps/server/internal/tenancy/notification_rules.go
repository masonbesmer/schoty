package tenancy

import (
	"context"

	"schoty/internal/api"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// NotificationRules lists the caller's levels for projects they can read now (ADR 0056).
func (s *Service) NotificationRules(ctx context.Context, actor, workspace uuid.UUID) ([]api.NotificationRule, error) {
	var items []api.NotificationRule
	err := s.inInbox(ctx, actor, workspace, false, func(m issueMutation, projects []uuid.UUID) error {
		rows, err := m.q.tx.Query(ctx, `SELECT project_id, level FROM notification_rules WHERE workspace_id = $1 AND user_id = $2 AND project_id = ANY($3::uuid[])
			ORDER BY project_id`, workspace, actor, projects)
		if err != nil {
			return err
		}
		items, err = pgx.CollectRows(rows, func(r pgx.CollectableRow) (api.NotificationRule, error) {
			var rule api.NotificationRule
			return rule, r.Scan(&rule.ProjectId, &rule.Level)
		})
		return err
	})
	if items == nil {
		items = []api.NotificationRule{}
	}
	return items, err
}

// SetNotificationRule sets (level non-nil) or removes the caller's level for a project they can read.
func (s *Service) SetNotificationRule(ctx context.Context, actor, workspace, project uuid.UUID, level *api.NotificationLevel) error {
	if level != nil && !level.Valid() {
		return IssueFieldError{Field: "level", Code: "invalid_level"}
	}
	return s.inWorkspace(ctx, actor, workspace, true, getWorkspace, func(q *tenantTx, current Workspace) error {
		if level == nil {
			// One's own stored rule can always be removed, even for a project no longer
			// readable; without one, the project must be readable (no existence oracle).
			tag, err := q.tx.Exec(ctx, `DELETE FROM notification_rules WHERE workspace_id = $1 AND user_id = $2 AND project_id = $3`, workspace, actor, project)
			if err != nil || tag.RowsAffected() > 0 {
				return err
			}
		}
		if _, err := getProject(ctx, q, actor, workspace, project, current.policy()); err != nil {
			return err
		}
		if level == nil {
			return nil
		}
		_, err := q.tx.Exec(ctx, `INSERT INTO notification_rules (workspace_id, user_id, project_id, level) VALUES ($1, $2, $3, $4)
			ON CONFLICT (workspace_id, user_id, project_id) DO UPDATE SET level = EXCLUDED.level, updated_at = statement_timestamp()`,
			workspace, actor, project, string(*level))
		return err
	})
}

// IssueWatch reports whether the caller watches a readable issue; with set non-nil it first
// starts (true) or stops (false) watching.
func (s *Service) IssueWatch(ctx context.Context, actor, workspace, issue uuid.UUID, set *bool) (bool, error) {
	var watching bool
	err := s.inWorkspace(ctx, actor, workspace, set != nil, getWorkspace, func(q *tenantTx, current Workspace) error {
		if _, _, err := getReadableIssue(ctx, q, actor, workspace, issue, current.policy()); err != nil {
			return err
		}
		if set == nil {
			return q.tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM issue_watchers WHERE workspace_id = $1 AND issue_id = $2 AND user_id = $3)`,
				workspace, issue, actor).Scan(&watching)
		}
		watching = *set
		statement := `INSERT INTO issue_watchers (workspace_id, issue_id, user_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`
		if !watching {
			statement = `DELETE FROM issue_watchers WHERE workspace_id = $1 AND issue_id = $2 AND user_id = $3`
		}
		_, err := q.tx.Exec(ctx, statement, workspace, issue, actor)
		return err
	})
	return watching, err
}

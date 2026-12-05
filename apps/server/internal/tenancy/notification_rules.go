package tenancy

import (
	"context"

	"schoty/internal/api"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// NotificationRules lists the caller's levels for projects they can read now (ADR 0056).
func (s *Service) NotificationRules(ctx context.Context, actor, org uuid.UUID) ([]api.NotificationRule, error) {
	var items []api.NotificationRule
	err := s.inInbox(ctx, actor, org, false, func(q *tenantTx, projects []uuid.UUID) error {
		rows, err := q.tx.Query(ctx, `SELECT project_id, level FROM notification_rules WHERE org_id = $1 AND user_id = $2 AND project_id = ANY($3::uuid[])
			ORDER BY project_id`, org, actor, projects)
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
func (s *Service) SetNotificationRule(ctx context.Context, actor, org, project uuid.UUID, level *api.NotificationLevel) error {
	if level != nil && !level.Valid() {
		return IssueFieldError{Field: "level", Code: "invalid_level"}
	}
	return s.inOrganization(ctx, actor, org, true, getOrganization, func(q *tenantTx, current Organization) error {
		if level == nil {
			// One's own stored rule can always be removed, even for a project no longer
			// readable; without one, the project must be readable (no existence oracle).
			tag, err := q.tx.Exec(ctx, `DELETE FROM notification_rules WHERE org_id = $1 AND user_id = $2 AND project_id = $3`, org, actor, project)
			if err != nil || tag.RowsAffected() > 0 {
				return err
			}
		}
		if _, err := getProject(ctx, q, actor, org, project, current.policy()); err != nil {
			return err
		}
		if level == nil {
			return nil
		}
		_, err := q.tx.Exec(ctx, `INSERT INTO notification_rules (org_id, user_id, project_id, level) VALUES ($1, $2, $3, $4)
			ON CONFLICT (org_id, user_id, project_id) DO UPDATE SET level = EXCLUDED.level, updated_at = statement_timestamp()`,
			org, actor, project, string(*level))
		return err
	})
}

// IssueWatch reports whether the caller watches a readable issue; with set non-nil it first
// starts (true) or stops (false) watching.
func (s *Service) IssueWatch(ctx context.Context, actor, org, issue uuid.UUID, set *bool) (bool, error) {
	var watching bool
	err := s.inOrganization(ctx, actor, org, set != nil, getOrganization, func(q *tenantTx, current Organization) error {
		if _, _, err := getReadableIssue(ctx, q, actor, org, issue, current.policy()); err != nil {
			return err
		}
		if set == nil {
			return q.tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM issue_watchers WHERE org_id = $1 AND issue_id = $2 AND user_id = $3)`,
				org, issue, actor).Scan(&watching)
		}
		watching = *set
		statement := `INSERT INTO issue_watchers (org_id, issue_id, user_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`
		if !watching {
			statement = `DELETE FROM issue_watchers WHERE org_id = $1 AND issue_id = $2 AND user_id = $3`
		}
		_, err := q.tx.Exec(ctx, statement, org, issue, actor)
		return err
	})
	return watching, err
}

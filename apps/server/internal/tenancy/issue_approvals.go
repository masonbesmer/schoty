package tenancy

import (
	"context"
	"encoding/json"

	"schoty/internal/api"
	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// ListIssueApprovals lists the approvals of a readable issue's current status.
func (s *Service) ListIssueApprovals(ctx context.Context, actor, workspace, id uuid.UUID) (api.IssueApprovalList, error) {
	var result api.IssueApprovalList
	err := s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		if _, _, err := getReadableIssue(ctx, q, actor, workspace, id, current.policy()); err != nil {
			return err
		}
		var err error
		result, err = listApprovals(ctx, q, workspace, id)
		return err
	})
	return result, err
}

// SetIssueApproval records (approve) or withdraws the caller's approval of the issue's
// current status. Only people who may edit the issue approve; people who can read it
// withdraw; withdrawing nothing changes nothing.
func (s *Service) SetIssueApproval(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta, tag *string, approve bool) (api.IssueApprovalList, int64, error) {
	var result api.IssueApprovalList
	var version int64
	err := s.inWorkspace(ctx, actor, workspace, true, getWorkspace, func(q *tenantTx, current Workspace) error {
		m := issueMutation{q: q, actor: actor, workspace: workspace, policy: current.policy()}
		var row sqlcdb.Issue
		var p Project
		var err error
		if approve {
			row, p, err = m.issue(ctx, id, tag, false)
		} else {
			// Anyone who can read the issue may take back their own approval.
			row, p, err = getReadableIssue(ctx, q, actor, workspace, id, current.policy())
			if err == nil {
				err = collabVersion(tag, row.Version)
			}
		}
		if err != nil {
			return err
		}
		version = row.Version
		var person bool
		if err := q.tx.QueryRow(ctx, `SELECT kind = 'person' FROM users WHERE id = $1`, actor).Scan(&person); err != nil {
			return err
		}
		if !person {
			return ErrForbidden
		}
		action, statement := "issue.approved", `INSERT INTO issue_approvals (workspace_id, issue_id, user_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`
		if !approve {
			action, statement = "issue.approval_withdrawn", `DELETE FROM issue_approvals WHERE workspace_id = $1 AND issue_id = $2 AND user_id = $3`
		}
		tagged, err := q.tx.Exec(ctx, statement, workspace, id, actor)
		if err != nil {
			return err
		}
		if tagged.RowsAffected() > 0 {
			if err := appendIssueActivity(ctx, q, actor, workspace, id, action, row.Version, nil); err != nil {
				return err
			}
			details, err := json.Marshal(map[string]string{"status": row.Status})
			if err != nil {
				return err
			}
			target, resource := id.String(), "issue"
			audit := sqlcdb.InsertAuditParams{ActorUserID: &actor, WorkspaceID: &workspace, Action: action, TargetType: &resource, TargetID: &target, Details: details}
			meta.apply(&audit)
			if err := q.InsertAudit(ctx, audit); err != nil {
				return err
			}
			if err := q.writer.AppendBy(ctx, q.tx, actor, sqlcdb.AppendTenantEventParams{WorkspaceID: workspace, Type: "issue.approvals_changed",
				ResourceType: "issue", ResourceID: id}); err != nil {
				return err
			}
			if approve {
				assignees, err := q.GetStoredIssueAssignees(ctx, sqlcdb.GetStoredIssueAssigneesParams{WorkspaceID: workspace, IssueID: id})
				if err != nil {
					return err
				}
				watchers, err := m.followers(ctx, id, p.ID, false, nil)
				if err != nil {
					return err
				}
				if err := m.notify(ctx, "approved", id, p.ID, nil, append(assignees, watchers...)); err != nil {
					return err
				}
			}
		}
		result, err = listApprovals(ctx, q, workspace, id)
		return err
	})
	return result, version, err
}

func listApprovals(ctx context.Context, q *tenantTx, workspace, id uuid.UUID) (api.IssueApprovalList, error) {
	rows, err := q.tx.Query(ctx, `SELECT a.user_id, u.display_name, a.approved_at FROM issue_approvals a JOIN users u ON u.id = a.user_id
		WHERE a.workspace_id = $1 AND a.issue_id = $2 ORDER BY a.approved_at, a.user_id`, workspace, id)
	if err != nil {
		return api.IssueApprovalList{}, err
	}
	items, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (api.IssueApproval, error) {
		var a api.IssueApproval
		return a, r.Scan(&a.UserId, &a.DisplayName, &a.ApprovedAt)
	})
	if items == nil {
		items = []api.IssueApproval{}
	}
	return api.IssueApprovalList{Items: items}, err
}

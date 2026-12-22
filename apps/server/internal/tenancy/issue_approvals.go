package tenancy

import (
	"context"
	"encoding/json"
	"slices"

	"schoty/internal/access"
	"schoty/internal/api"
	"schoty/internal/db/sqlcdb"
	flow "schoty/internal/workflow"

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
		result, err = issueMutation{q: q, workspace: workspace, actor: actor, policy: current.policy()}.listApprovals(ctx, id)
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
		result, err = m.listApprovals(ctx, id)
		return err
	})
	return result, version, err
}

func (m issueMutation) listApprovals(ctx context.Context, id uuid.UUID) (api.IssueApprovalList, error) {
	rows, err := m.q.tx.Query(ctx, `SELECT a.user_id, u.display_name, a.approved_at FROM issue_approvals a JOIN users u ON u.id = a.user_id
		WHERE a.workspace_id = $1 AND a.issue_id = $2 ORDER BY a.approved_at, a.user_id`, m.workspace, id)
	if err != nil {
		return api.IssueApprovalList{}, err
	}
	items, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (api.IssueApproval, error) {
		var a api.IssueApproval
		err := r.Scan(&a.UserId, &a.DisplayName, &a.ApprovedAt)
		a.DisplayName = m.personName(a.UserId, a.DisplayName)
		return a, err
	})
	if items == nil {
		items = []api.IssueApproval{}
	}
	return api.IssueApprovalList{Items: items}, err
}

// awaiting is one status of one project's issue type whose outgoing defined transitions need
// approvals the caller's approval would count toward (ADR 0113).
type awaiting struct {
	project       uuid.UUID
	typeKey, from string
}

// ListIssuesAwaitingApproval lists, by id, the live issues the caller may approve (ADR 0113):
// in a project where they are a contributor or manager, of a type with a bound workflow whose
// defined transition from the issue's status has an `approvals` rule the caller's role counts
// for, with fewer approvals than the rule needs, and not yet approved by the caller. Approvers'
// roles are not weighed here; the transition still evaluates the rule (ADR 0055).
func (s *Service) ListIssuesAwaitingApproval(ctx context.Context, actor, workspace uuid.UUID, cursor *string, limit int32) (IssuePage, error) {
	after, err := pageStart(cursor, limit)
	if err != nil {
		return IssuePage{}, err
	}
	page := IssuePage{Items: []Issue{}}
	err = s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		var person bool
		if err := q.tx.QueryRow(ctx, `SELECT kind = 'person' FROM users WHERE id = $1`, actor).Scan(&person); err != nil || !person {
			return err // service identities never approve
		}
		needed := map[awaiting]int32{}
		prefixes := map[uuid.UUID]string{}
		definitions := map[[2]any]api.WorkflowDefinition{}
		params := sqlcdb.ListProjectAccessParams{ActorID: actor, WorkspaceID: workspace, IncludeArchived: false, PageSize: 100}
		for {
			rows, err := q.ListProjectAccess(ctx, params)
			if err != nil {
				return err
			}
			for _, row := range rows {
				p := access.ProjectFromRow(row, current.policy())
				if !p.CanMutateIssues() {
					continue
				}
				manager := p.EffectiveRole() == access.Manager
				prefixes[row.Project.ID] = row.Project.Key
				if err := approvalStatuses(ctx, q, workspace, row.Project.ID, manager, definitions, needed); err != nil {
					return err
				}
			}
			if len(rows) < int(params.PageSize) {
				break
			}
			params.AfterID = rows[len(rows)-1].Project.ID
		}
		if len(needed) == 0 {
			return nil
		}
		var projects []uuid.UUID
		var types, statuses []string
		var counts []int32
		for key, count := range needed {
			projects, types, statuses, counts = append(projects, key.project), append(types, key.typeKey), append(statuses, key.from), append(counts, count)
		}
		rows, err := q.tx.Query(ctx, `SELECT i.id FROM issues i
			JOIN unnest($2::uuid[], $3::text[], $4::text[], $5::int[]) AS w(project_id, type_key, status, needed)
			  ON (i.project_id, i.type_key, i.status) = (w.project_id, w.type_key, w.status)
			WHERE i.workspace_id = $1 AND i.deleted_at IS NULL AND i.id > $6
			  AND NOT EXISTS (SELECT FROM issue_approvals a WHERE a.workspace_id = $1 AND a.issue_id = i.id AND a.user_id = $7)
			  AND (SELECT count(*) FROM issue_approvals a WHERE a.workspace_id = $1 AND a.issue_id = i.id) < w.needed
			ORDER BY i.id LIMIT $8`, workspace, projects, types, statuses, counts, after, actor, limit+1)
		if err != nil {
			return err
		}
		ids, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
		if err != nil {
			return err
		}
		if len(ids) > int(limit) {
			ids = ids[:limit]
			page.NextCursor = encodeCursor(ids[limit-1])
		}
		if len(ids) == 0 {
			return nil
		}
		found, err := q.GetIssueQueryRows(ctx, sqlcdb.GetIssueQueryRowsParams{WorkspaceID: workspace, IssueIds: ids})
		if err != nil {
			return err
		}
		slices.SortFunc(found, func(a, b sqlcdb.Issue) int { return slices.Compare(a.ID[:], b.ID[:]) })
		m := issueMutation{q: q, workspace: workspace, actor: actor, policy: current.policy()}
		page.Items, err = m.loadIssues(ctx, found, prefixes)
		return err
	})
	return page, err
}

// approvalStatuses adds, for each issue type of a project with a bound workflow, the statuses
// whose outgoing defined transitions have an `approvals` rule a caller with this role counts
// for, keeping the largest count a status needs.
func approvalStatuses(ctx context.Context, q *tenantTx, workspace, project uuid.UUID, manager bool, cache map[[2]any]api.WorkflowDefinition, needed map[awaiting]int32) error {
	rows, err := q.tx.Query(ctx, `SELECT type_key, workflow_id, workflow_version FROM project_type_configs
		WHERE workspace_id = $1 AND project_id = $2 AND workflow_id IS NOT NULL`, workspace, project)
	if err != nil {
		return err
	}
	type binding struct {
		typeKey  string
		workflow uuid.UUID
		version  int64
	}
	bindings, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (binding, error) {
		var b binding
		return b, r.Scan(&b.typeKey, &b.workflow, &b.version)
	})
	if err != nil {
		return err
	}
	for _, b := range bindings {
		def, ok := cache[[2]any{b.workflow, b.version}]
		if !ok {
			if def, err = loadWorkflowVersion(ctx, q, workspace, b.workflow, b.version); err != nil {
				return err
			}
			cache[[2]any{b.workflow, b.version}] = def
		}
		for _, edge := range def.Transitions {
			visit := func(rule *api.WorkflowRule) {
				if rule.Kind != "approvals" || rule.Count == nil || rule.Role != nil && *rule.Role == "manager" && !manager {
					return
				}
				key := awaiting{project: project, typeKey: b.typeKey, from: edge.From}
				needed[key] = max(needed[key], *rule.Count)
			}
			flow.Visit(edge.Condition, visit)
			flow.Visit(edge.Validator, visit)
		}
	}
	return nil
}

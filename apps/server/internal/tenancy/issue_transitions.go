package tenancy

import (
	"bytes"
	"context"
	"encoding/json"
	"slices"

	"schoty/internal/access"
	"schoty/internal/api"
	"schoty/internal/customfield"
	"schoty/internal/db/sqlcdb"
	flow "schoty/internal/workflow"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

const blockedWarning = "blocked"

type transitionState struct {
	facts  []sqlcdb.GetIssueWorkflowFactsRow
	fields map[uuid.UUID]api.FieldValue
	rules  map[uuid.UUID]issueFieldRule
	policy access.Project
	// pulls are the issue's stored pull/merge request links; approvers are the current
	// project roles of everyone but the acting user who approved the current status.
	pulls     []pullLink
	approvers []access.ProjectRole
}

type pullLink struct{ state, ci *string }

// TransitionRuleError is a failed condition or validator with the kinds of the rules
// that decided it; it never carries the facts those rules read.
type TransitionRuleError struct {
	err   error
	Rules []api.WorkflowRuleKind
}

func (e TransitionRuleError) Error() string { return e.err.Error() }
func (e TransitionRuleError) Unwrap() error { return e.err }

func (m issueMutation) transitionState(ctx context.Context, row sqlcdb.Issue, p Project, def api.WorkflowDefinition) (transitionState, error) {
	rules, err := m.fieldRules(ctx, p.ID, row.TypeKey)
	if err != nil {
		return transitionState{}, err
	}
	if !workflowCompatible(def, rules) {
		return transitionState{}, ErrWorkflowBinding
	}
	facts, err := m.q.GetIssueWorkflowFacts(ctx, sqlcdb.GetIssueWorkflowFactsParams{OrgID: m.org, IssueID: &row.ID})
	if err != nil {
		return transitionState{}, err
	}
	state := transitionState{facts: facts, rules: rules, policy: p.Policy}
	if err := m.readTransitionFields(ctx, row.ID, &state); err != nil {
		return state, err
	}
	kinds := map[api.WorkflowRuleKind]bool{}
	for _, edge := range def.Transitions {
		for _, rule := range []*api.WorkflowRule{edge.Condition, edge.Validator} {
			flow.Visit(rule, func(r *api.WorkflowRule) { kinds[r.Kind] = true })
		}
	}
	if kinds["git-pull-request"] || kinds["git-ci-passing"] {
		rows, err := m.q.tx.Query(ctx, `SELECT state, ci_status FROM git_links WHERE org_id = $1 AND issue_id = $2 AND kind = 'pull_request'`, m.org, row.ID)
		if err != nil {
			return state, err
		}
		if state.pulls, err = pgx.CollectRows(rows, func(r pgx.CollectableRow) (pullLink, error) {
			var l pullLink
			return l, r.Scan(&l.state, &l.ci)
		}); err != nil {
			return state, err
		}
	}
	if kinds["approvals"] {
		rows, err := m.q.tx.Query(ctx, `SELECT user_id FROM issue_approvals WHERE org_id = $1 AND issue_id = $2 AND user_id <> $3`, m.org, row.ID, m.actor)
		if err != nil {
			return state, err
		}
		users, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
		if err != nil {
			return state, err
		}
		for _, user := range users {
			role, err := m.projectRole(ctx, user, p.ID)
			if err != nil {
				return state, err
			}
			state.approvers = append(state.approvers, role)
		}
	}
	return state, nil
}

func (m issueMutation) readTransitionFields(ctx context.Context, id uuid.UUID, state *transitionState) error {
	rows, err := m.q.ListVisibleIssueFieldValues(ctx, sqlcdb.ListVisibleIssueFieldValuesParams{OrgID: m.org, IssueIds: []uuid.UUID{id}})
	if err != nil {
		return err
	}
	state.fields = make(map[uuid.UUID]api.FieldValue, len(rows))
	for _, row := range rows {
		if row.Value == nil {
			continue
		}
		var value api.FieldValue
		if err := json.Unmarshal(row.Value, &value); err != nil {
			return err
		}
		state.fields[row.FieldID] = value
	}
	return nil
}

func (s transitionState) hasIncomplete(relation string) bool {
	for _, fact := range s.facts {
		if fact.Relation == relation && fact.Category != "done" && fact.Category != "canceled" {
			return true
		}
	}
	return false
}

func (s transitionState) leaf(rule *api.WorkflowRule) bool {
	switch rule.Kind {
	case "role":
		switch *rule.Role {
		case "owner", "admin", "guest":
			return string(s.policy.Organization.Role) == string(*rule.Role)
		default:
			return string(s.policy.EffectiveRole()) == string(*rule.Role)
		}
	case "field-required":
		_, found := s.fields[*rule.FieldId]
		return found
	case "field-equals":
		value, found := s.fields[*rule.FieldId]
		if !found {
			return false
		}
		normalized, err := customfield.Value(s.rules[*rule.FieldId].definition, *rule.Value, nil)
		if err != nil {
			return false
		}
		left, lerr := json.Marshal(value)
		right, rerr := json.Marshal(normalized)
		return lerr == nil && rerr == nil && bytes.Equal(left, right)
	case "children-complete":
		return !s.hasIncomplete("child")
	case "no-open-blockers":
		return !s.hasIncomplete("blocked-by")
	case "related-status":
		return slices.ContainsFunc(s.facts, func(fact sqlcdb.GetIssueWorkflowFactsRow) bool {
			return fact.Relation == string(*rule.Relation) && fact.Category == string(*rule.Category)
		})
	case "git-pull-request":
		return slices.ContainsFunc(s.pulls, func(l pullLink) bool {
			return l.state != nil && (*l.state == string(*rule.PrState) || *rule.PrState == "open" && *l.state == "draft")
		})
	case "git-ci-passing":
		counted := 0
		for _, l := range s.pulls {
			if l.state != nil && *l.state == "closed" {
				continue
			}
			if l.ci == nil || *l.ci != "success" {
				return false
			}
			counted++
		}
		return counted > 0
	case "approvals":
		approved := 0
		for _, role := range s.approvers {
			if role == access.Manager || role == access.Contributor && (rule.Role == nil || *rule.Role == "contributor") {
				approved++
			}
		}
		return approved >= int(*rule.Count)
	default:
		return false
	}
}

func (s *Service) ListIssueTransitions(ctx context.Context, actor, org, id uuid.UUID) (api.WorkflowTransitionPage, int64, error) {
	page := api.WorkflowTransitionPage{Items: []api.AvailableTransition{}, Warnings: []string{}}
	var version int64
	err := s.inOrganization(ctx, actor, org, false, getOrganization, func(q *tenantTx, current Organization) error {
		row, p, err := getReadableIssue(ctx, q, actor, org, id, current.policy())
		if err != nil {
			return err
		}
		version = row.Version
		m := issueMutation{q: q, org: org, actor: actor, policy: current.policy()}
		def, err := m.boundWorkflow(ctx, p.ID, row.TypeKey, true)
		if err != nil {
			return err
		}
		page.Statuses = def.Statuses
		if !p.Policy.CanMutateIssues() {
			return nil
		}
		state, err := m.transitionState(ctx, row, p, def)
		if err != nil {
			return err
		}
		for _, edge := range def.Transitions {
			if edge.From == row.Status && flow.Evaluate(edge.Condition, state.leaf) {
				page.Items = append(page.Items, api.AvailableTransition{Id: edge.Id, Name: edge.Name, To: edge.To})
			}
		}
		if len(page.Items) > 0 && state.hasIncomplete("blocked-by") {
			page.Warnings = append(page.Warnings, blockedWarning)
		}
		return nil
	})
	return page, version, err
}

func (s *Service) TransitionIssue(ctx context.Context, actor, org, id uuid.UUID, meta AuditMeta, tag *string, key string, input api.IssueTransition) (Issue, error) {
	request := struct {
		ID    uuid.UUID
		Tag   *string
		Input api.IssueTransition
	}{id, tag, input}
	return s.runIssueMutation(ctx, actor, org, meta, "issue.transitioned", key, request, func(m issueMutation) (sqlcdb.Issue, Project, uuid.UUID, error) {
		row, p, err := m.issue(ctx, id, tag, false)
		if err != nil {
			return row, p, p.ID, err
		}
		def, err := m.boundWorkflow(ctx, p.ID, row.TypeKey, true)
		if err != nil {
			return row, p, p.ID, err
		}
		idx := slices.IndexFunc(def.Transitions, func(edge api.WorkflowTransition) bool {
			return edge.Id == input.TransitionId && edge.From == row.Status
		})
		if idx < 0 {
			return row, p, p.ID, ErrTransitionUnavailable
		}
		state, err := m.transitionState(ctx, row, p, def)
		if err != nil {
			return row, p, p.ID, err
		}
		row, err = m.applyTransition(ctx, row, p, def.Transitions[idx], state, input.Fields, input.AcknowledgedWarnings)
		return row, p, p.ID, err
	})
}

// applyTransition rechecks the condition, applies transition fields, runs the
// validator and warning checks, and writes the new status. Callers hold the
// issue lock and have resolved the edge from the issue's current status.
func (m issueMutation) applyTransition(ctx context.Context, row sqlcdb.Issue, p Project, edge api.WorkflowTransition,
	state transitionState, fields *api.IssueFieldValues, warnings *[]string,
) (sqlcdb.Issue, error) {
	if ok, kinds := flow.Explain(edge.Condition, state.leaf); !ok {
		return row, TransitionRuleError{ErrTransitionUnavailable, kinds}
	}
	if err := m.applyCustomFields(ctx, row, p.ID, fields, false); err != nil {
		return row, err
	}
	if fields != nil {
		if err := m.readTransitionFields(ctx, row.ID, &state); err != nil {
			return row, err
		}
	}
	if ok, kinds := flow.Explain(edge.Validator, state.leaf); !ok {
		return row, TransitionRuleError{ErrTransitionValidator, kinds}
	}
	acknowledged := false
	if warnings != nil {
		if len(*warnings) > 1 || len(*warnings) == 1 && (*warnings)[0] != blockedWarning {
			return row, IssueFieldError{Field: "acknowledgedWarnings", Code: "unknown_warning"}
		}
		acknowledged = len(*warnings) == 1
	}
	if !acknowledged && state.hasIncomplete("blocked-by") {
		return row, ErrTransitionWarning
	}
	row, err := m.q.SetIssueWorkflowStatus(ctx, sqlcdb.SetIssueWorkflowStatusParams{OrgID: m.org, ID: row.ID, Status: edge.To})
	if err != nil {
		return row, err
	}
	watchers, err := m.watchers(ctx, row)
	if err != nil {
		return row, err
	}
	return row, m.notify(ctx, "status_changed", row.ID, p.ID, nil, watchers)
}

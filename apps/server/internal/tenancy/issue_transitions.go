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
)

const blockedWarning = "blocked"

type transitionState struct {
	facts  []sqlcdb.GetIssueWorkflowFactsRow
	fields map[uuid.UUID]api.FieldValue
	rules  map[uuid.UUID]issueFieldRule
	policy access.Project
}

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
	err = m.readTransitionFields(ctx, row.ID, &state)
	return state, err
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
	if !flow.Evaluate(edge.Condition, state.leaf) {
		return row, ErrTransitionUnavailable
	}
	if err := m.applyCustomFields(ctx, row, p.ID, fields, false); err != nil {
		return row, err
	}
	if fields != nil {
		if err := m.readTransitionFields(ctx, row.ID, &state); err != nil {
			return row, err
		}
	}
	if !flow.Evaluate(edge.Validator, state.leaf) {
		return row, ErrTransitionValidator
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

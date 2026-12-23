package tenancy

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"slices"
	"time"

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
	// project roles of the people who approved the current status, except the actor and
	// those behind it, and people the two-factor policy refuses.
	pulls     []pullLink
	approvers []access.ProjectRole
}

type pullLink struct{ state, ci *string }

// TransitionRuleError is a failed condition or validator with the kinds of the rules
// that decided it; it never carries the facts those rules read. Unmet says what every
// unmet rule asks for (ADR 0179), where the caller may be told.
type TransitionRuleError struct {
	err   error
	Rules []api.WorkflowRuleKind
	Unmet []api.UnmetRule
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
	facts, err := m.q.GetIssueWorkflowFacts(ctx, sqlcdb.GetIssueWorkflowFactsParams{WorkspaceID: m.workspace, IssueID: &row.ID})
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
		rows, err := m.q.tx.Query(ctx, `SELECT state, ci_status FROM git_links WHERE workspace_id = $1 AND issue_id = $2 AND kind = 'pull_request'`, m.workspace, row.ID)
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
		// Approvals by the actor, or by the person behind it, do not count (ADR 0055): an agent's
		// unfinished runs' requesters, the creators of the actor's live tokens, and the owner
		// and publisher of the automation rule whose step this is.
		rows, err := m.q.tx.Query(ctx, `SELECT a.user_id FROM issue_approvals a WHERE a.workspace_id = $1 AND a.issue_id = $2 AND a.user_id <> $3
			AND NOT EXISTS (SELECT FROM agent_runs r WHERE r.workspace_id = $1 AND r.agent_user_id = $3 AND r.requested_by = a.user_id
				AND r.state NOT IN ('succeeded', 'failed', 'canceled', 'unknown'))
			AND NOT EXISTS (SELECT FROM api_tokens t WHERE t.workspace_id = $1 AND t.user_id = $3 AND t.created_by = a.user_id AND t.revoked_at IS NULL)
			AND NOT EXISTS (SELECT FROM automation_runs ar JOIN automation_rules ru ON (ru.workspace_id, ru.id) = (ar.workspace_id, ar.rule_id)
				JOIN automation_rule_versions v ON (v.workspace_id, v.rule_id, v.number) = (ar.workspace_id, ar.rule_id, ar.rule_version)
				WHERE ar.workspace_id = $1 AND ar.id = $4 AND a.user_id IN (ru.owner_id, v.published_by))`,
			m.workspace, row.ID, m.actor, automationRunOf(ctx))
		if err != nil {
			return state, err
		}
		users, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
		if err != nil || len(users) == 0 {
			return state, err
		}
		// One lookup for every approver's current role (the notification fan-out's, ADR 0056);
		// people the two-factor policy refuses do not count (ADR 0057).
		approvers, err := m.q.ListNotificationRecipients(ctx, sqlcdb.ListNotificationRecipientsParams{WorkspaceID: m.workspace, ProjectID: p.ID, Kind: "approved", UserIds: users})
		if err != nil {
			return state, err
		}
		for _, a := range approvers {
			if !a.Active || a.TwoFactorRefused {
				continue
			}
			policy := access.ProjectFromRow(sqlcdb.ListProjectAccessRow{Project: a.Project, UserGrant: a.UserGrant, GrantsOnly: a.GrantsOnly},
				access.Workspace{Active: true, Role: access.WorkspaceRole(a.Role)})
			if policy.CanRead() {
				state.approvers = append(state.approvers, policy.EffectiveRole())
			}
		}
	}
	return state, nil
}

func (m issueMutation) readTransitionFields(ctx context.Context, id uuid.UUID, state *transitionState) error {
	rows, err := m.q.ListVisibleIssueFieldValues(ctx, sqlcdb.ListVisibleIssueFieldValuesParams{WorkspaceID: m.workspace, IssueIds: []uuid.UUID{id}})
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

// refused is the error of a transition whose rule fails, or nil when it passes.
func (s transitionState) refused(reason error, rule *api.WorkflowRule) error {
	ok, kinds := flow.Explain(rule, s.leaf)
	if ok {
		return nil
	}
	return TransitionRuleError{err: reason, Rules: kinds, Unmet: s.unmet(rule)}
}

// unmet describes the parts of rule the issue does not meet, for its editors: the fields and the approvals they ask for.
func (s transitionState) unmet(rule *api.WorkflowRule) []api.UnmetRule {
	out := []api.UnmetRule{}
	for _, leaf := range flow.Unmet(rule, s.leaf) {
		value := api.UnmetRule{Kind: string(leaf.Kind), FieldId: leaf.FieldId, Needed: leaf.Count}
		if leaf.FieldId != nil {
			if field, ok := s.rules[*leaf.FieldId]; ok {
				value.FieldName = &field.definition.Name
			}
		}
		if leaf.Kind == "approvals" {
			given, role := int32(s.approved(leaf.Role)), api.UnmetRuleRole("contributor")
			if leaf.Role != nil {
				role = api.UnmetRuleRole(*leaf.Role)
			}
			value.Given, value.Role = &given, &role
		}
		out = append(out, value)
	}
	return out
}

// approved counts the approvals that an approvals rule for role takes.
func (s transitionState) approved(role *api.WorkflowRuleRole) int {
	count := 0
	for _, approver := range s.approvers {
		if approver == access.Manager || approver == access.Contributor && (role == nil || *role == "contributor") {
			count++
		}
	}
	return count
}

func (s transitionState) leaf(rule *api.WorkflowRule) bool {
	switch rule.Kind {
	case "role":
		switch *rule.Role {
		case "owner", "admin", "guest":
			return string(s.policy.Workspace.Role) == string(*rule.Role)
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
		return s.approved(rule.Role) >= int(*rule.Count)
	default:
		return false
	}
}

// ListIssueTransitions lists the status changes the actor can make now; with to, also the route to that status.
func (s *Service) ListIssueTransitions(ctx context.Context, actor, workspace, id uuid.UUID, to *string) (api.WorkflowTransitionPage, int64, error) {
	page := api.WorkflowTransitionPage{Items: []api.AvailableTransition{}, Warnings: []string{}}
	var version int64
	err := s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		row, p, err := getReadableIssue(ctx, q, actor, workspace, id, current.policy())
		if err != nil {
			return err
		}
		version = row.Version
		m := issueMutation{q: q, workspace: workspace, actor: actor, policy: current.policy()}
		def, open, err := m.boundFlow(ctx, p.ID, row.TypeKey, true)
		if err != nil {
			return err
		}
		page.Statuses = def.Statuses
		page.OpenTransitions = &open
		needed := slices.ContainsFunc(def.Transitions, func(edge api.WorkflowTransition) bool {
			found := false
			for _, rule := range []*api.WorkflowRule{edge.Condition, edge.Validator} {
				flow.Visit(rule, func(r *api.WorkflowRule) { found = found || r.Kind == "approvals" })
			}
			return edge.From == row.Status && found
		})
		page.ApprovalsNeeded = &needed
		direct := []string{}
		page.DirectStatuses = &direct
		unavailable := []api.UnavailableTransition{}
		page.Unavailable = &unavailable
		if !p.Policy.CanMutateIssues() {
			return nil
		}
		direct = directStatuses(def, open, row.Status)
		page.DirectStatuses = &direct
		state, err := m.transitionState(ctx, row, p, def)
		if err != nil {
			return err
		}
		for _, edge := range def.Transitions {
			if edge.From != row.Status {
				continue
			}
			// A transition whose condition fails is listed with the kinds of the failed rules, so clients can show it
			// disabled with the reason instead of leaving it out (ADR 0155).
			if ok, kinds := flow.Explain(edge.Condition, state.leaf); ok {
				unmet := state.unmet(edge.Validator)
				page.Items = append(page.Items, api.AvailableTransition{Id: edge.Id, Name: edge.Name, To: edge.To, UnmetRules: &unmet})
			} else {
				failed := make([]string, 0, len(kinds))
				for _, kind := range kinds {
					failed = append(failed, string(kind))
				}
				unmet := state.unmet(edge.Condition)
				unavailable = append(unavailable, api.UnavailableTransition{Id: edge.Id, Name: edge.Name, To: edge.To, FailedRules: failed, UnmetRules: &unmet})
			}
		}
		page.Unavailable = &unavailable
		if to != nil {
			route := transitionRoute(def, state, row.Status, *to)
			page.Route = &route
		}
		if len(page.Items) > 0 && state.hasIncomplete("blocked-by") {
			page.Warnings = append(page.Warnings, blockedWarning)
		}
		return nil
	})
	return page, version, err
}

// transitionRoute is the shortest run of defined transitions from status from to status to whose rules all pass for the
// actor now. As in reaches, no rule reads what changes on the way, except approvals, which count for the current
// status only: after the first step there are none. Done and Canceled statuses only end a route. Without a route it
// names the rules on the transitions out of the statuses that were reached.
func transitionRoute(def api.WorkflowDefinition, state transitionState, from, to string) api.TransitionRoute {
	route := api.TransitionRoute{Steps: []api.AvailableTransition{}}
	if from == to {
		return route
	}
	later := state
	later.approvers = nil
	came := map[string]api.WorkflowTransition{}
	reached := map[string]bool{from: true}
	closed := func(status string) bool {
		st, ok := flow.Status(def, status)
		return ok && (st.Category == "done" || st.Category == "canceled")
	}
	unmet := map[uuid.UUID][]api.UnmetRule{}
	for queue := []string{from}; len(queue) > 0 && !reached[to]; queue = queue[1:] {
		at := later
		if queue[0] == from {
			at = state
		}
		for _, edge := range def.Transitions {
			if edge.From != queue[0] || reached[edge.To] || edge.To != to && closed(edge.To) {
				continue
			}
			if missing := append(at.unmet(edge.Condition), at.unmet(edge.Validator)...); len(missing) > 0 {
				unmet[edge.Id] = missing
				continue
			}
			reached[edge.To], came[edge.To] = true, edge
			queue = append(queue, edge.To)
		}
	}
	if reached[to] {
		for status := to; status != from; status = came[status].From {
			edge := came[status]
			route.Steps = append(route.Steps, api.AvailableTransition{Id: edge.Id, Name: edge.Name, To: edge.To})
		}
		slices.Reverse(route.Steps)
		return route
	}
	// Only the stops on a way there: the refused transitions into statuses from which defined ones lead to the target.
	leads := map[string]bool{to: true}
	for grew := true; grew; {
		grew = false
		for _, edge := range def.Transitions {
			if leads[edge.To] && !leads[edge.From] && !closed(edge.From) {
				leads[edge.From], grew = true, true
			}
		}
	}
	missing := []api.UnmetRule{}
	for _, edge := range def.Transitions {
		if leads[edge.To] && !reached[edge.To] {
			missing = append(missing, unmet[edge.Id]...)
		}
	}
	route.UnmetRules = &missing
	return route
}

func (s *Service) TransitionIssue(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta, tag *string, key string, input api.IssueTransition) (Issue, error) {
	request := struct {
		ID    uuid.UUID
		Tag   *string
		Input api.IssueTransition
	}{id, tag, input}
	return s.runIssueMutation(ctx, actor, workspace, meta, "issue.transitioned", key, request, func(m issueMutation) (sqlcdb.Issue, Project, uuid.UUID, error) {
		row, p, err := m.issue(ctx, id, tag, false)
		if err != nil {
			return row, p, p.ID, err
		}
		def, open, err := m.boundFlow(ctx, p.ID, row.TypeKey, true)
		if err != nil {
			return row, p, p.ID, err
		}
		switch {
		case input.TransitionId == nil && input.ToStatus == nil:
			return row, p, p.ID, IssueFieldError{Field: "transitionId", Code: "required"}
		case input.TransitionId != nil && input.ToStatus != nil:
			return row, p, p.ID, IssueFieldError{Field: "toStatus", Code: "conflicts_with_transition"}
		case input.ToStatus != nil:
			row, err = m.moveToStatus(ctx, row, p, def, open, *input.ToStatus, input.Fields, input.AcknowledgedWarnings)
			return row, p, p.ID, err
		}
		idx := slices.IndexFunc(def.Transitions, func(edge api.WorkflowTransition) bool {
			return edge.Id == *input.TransitionId && edge.From == row.Status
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

// directStatuses are the statuses an issue in status from may move to without a defined
// transition (ADR 0093): with open transitions, every other status of the workflow that no
// defined transition from it leads to. Where one does, its rules decide.
func directStatuses(def api.WorkflowDefinition, open bool, from string) []string {
	out := []string{}
	if !open {
		return out
	}
	for _, status := range def.Statuses {
		if status.Id != from && !slices.ContainsFunc(def.Transitions, func(edge api.WorkflowTransition) bool {
			return edge.From == from && edge.To == status.Id
		}) {
			out = append(out, status.Id)
		}
	}
	return out
}

// moveToStatus moves the issue to status to: by the one defined transition from its current
// status to it (its condition, validator, fields and warning apply), else directly when the
// workflow has open transitions. Several defined transitions need a choice. Callers hold the
// issue lock.
func (m issueMutation) moveToStatus(ctx context.Context, row sqlcdb.Issue, p Project, def api.WorkflowDefinition, open bool, to string,
	fields *api.IssueFieldValues, warnings *[]string,
) (sqlcdb.Issue, error) {
	var edges []api.WorkflowTransition
	for _, edge := range def.Transitions {
		if edge.From == row.Status && edge.To == to {
			edges = append(edges, edge)
		}
	}
	switch len(edges) {
	case 0:
		if !slices.Contains(directStatuses(def, open, row.Status), to) {
			return row, ErrTransitionUnavailable
		}
		if fields != nil {
			return row, IssueFieldError{Field: "fields", Code: "not_allowed"}
		}
		return m.moveDirectly(ctx, row, p, to)
	case 1:
		state, err := m.transitionState(ctx, row, p, def)
		if err != nil {
			return row, err
		}
		return m.applyTransition(ctx, row, p, edges[0], state, fields, warnings)
	default:
		choice := TransitionChoiceError{Transitions: make([]api.AvailableTransition, 0, len(edges))}
		for _, edge := range edges {
			choice.Transitions = append(choice.Transitions, api.AvailableTransition{Id: edge.Id, Name: edge.Name, To: edge.To})
		}
		return row, choice
	}
}

// checkArrival applies the destination workflow's rules to a project move (ADR 0114, amended by ADR 0121). The issue
// keeps its status id, so when the destination type's workflow has open transitions off, the status must be one the
// mover could put the issue into there (reaches). Between two bindings of the same workflow version the issue's
// approvals count as given: it reached its status under the same rules, which binding guards (ADR 0121); the
// mover's role and the issue's fields, links and relations are still checked in the destination. Callers have
// checked that the status exists in the destination (validateStatus).
func (m issueMutation) checkArrival(ctx context.Context, row sqlcdb.Issue, source uuid.UUID, target Project) error {
	def, open, err := m.boundFlow(ctx, target.ID, row.TypeKey, false)
	if err != nil || open {
		return err
	}
	from, err := m.q.GetProjectIssueStatus(ctx, sqlcdb.GetProjectIssueStatusParams{WorkspaceID: m.workspace, ProjectID: source, TypeKey: row.TypeKey})
	if err != nil {
		return err
	}
	to, err := m.q.GetProjectIssueStatus(ctx, sqlcdb.GetProjectIssueStatusParams{WorkspaceID: m.workspace, ProjectID: target.ID, TypeKey: row.TypeKey})
	if err != nil {
		return err
	}
	same := from.WorkflowID != nil && to.WorkflowID != nil && *from.WorkflowID == *to.WorkflowID && *from.WorkflowVersion == *to.WorkflowVersion
	reached, failed, err := m.reaches(ctx, row, target, def, same)
	if err != nil || reached {
		return err
	}
	return TransitionRuleError{err: ErrMoveStatusUnreachable, Rules: failed}
}

// reaches reports whether the actor could put the issue, as it is now, into its status in project p under def: it is
// the initial status, or one reached from it by defined transitions whose condition and validator all pass for the
// actor (their role in p, the issue's fields, links and relations). Approvals count as met when approved is set,
// else as none. The rules read nothing that changes along the way, so a transition either passes from wherever it
// starts or never does, and a breadth-first walk from the initial status finds every status the actor could reach
// (ADR 0114 §2). When the status is not reached, the kinds are those of the rules that failed on the transitions from
// a reached status into the unreached ones on a path to it (ADR 0121); none when no defined transition leads there.
func (m issueMutation) reaches(ctx context.Context, row sqlcdb.Issue, p Project, def api.WorkflowDefinition, approved bool) (bool, []api.WorkflowRuleKind, error) {
	if row.Status == def.InitialStatus {
		return true, nil, nil
	}
	state, err := m.transitionState(ctx, row, p, def)
	if err != nil {
		return false, nil, err
	}
	state.approvers = nil
	leaf := state.leaf
	if approved {
		leaf = func(rule *api.WorkflowRule) bool { return rule.Kind == "approvals" || state.leaf(rule) }
	}
	passes := func(edge api.WorkflowTransition) (bool, []api.WorkflowRuleKind) {
		ok, kinds := flow.Explain(edge.Condition, leaf)
		if ok {
			ok, kinds = flow.Explain(edge.Validator, leaf)
		}
		return ok, kinds
	}
	reached := map[string]bool{def.InitialStatus: true}
	for queue := []string{def.InitialStatus}; len(queue) > 0; queue = queue[1:] {
		for _, edge := range def.Transitions {
			if edge.From == queue[0] && !reached[edge.To] {
				if ok, _ := passes(edge); ok {
					reached[edge.To] = true
					queue = append(queue, edge.To)
				}
			}
		}
	}
	if reached[row.Status] {
		return true, nil, nil
	}
	// The unreached statuses from which a defined path through unreached statuses leads to the issue's status.
	leads := map[string]bool{row.Status: true}
	for grew := true; grew; {
		grew = false
		for _, edge := range def.Transitions {
			if leads[edge.To] && !leads[edge.From] && !reached[edge.From] {
				leads[edge.From], grew = true, true
			}
		}
	}
	var failed []api.WorkflowRuleKind
	for _, edge := range def.Transitions {
		if !reached[edge.From] || !leads[edge.To] {
			continue
		}
		_, kinds := passes(edge)
		for _, kind := range kinds {
			if !slices.Contains(failed, kind) {
				failed = append(failed, kind)
			}
		}
	}
	return false, failed, nil
}

// moveDirectly writes a status change that no defined transition covers (ADR 0093). The
// caller checked that the workflow allows it; the caller's mutation records the audit,
// event and activity, and the status history trigger records the change.
func (m issueMutation) moveDirectly(ctx context.Context, row sqlcdb.Issue, p Project, to string) (sqlcdb.Issue, error) {
	row, err := m.q.SetIssueWorkflowStatus(ctx, sqlcdb.SetIssueWorkflowStatusParams{WorkspaceID: m.workspace, ID: row.ID, Status: to})
	if err != nil {
		return row, err
	}
	return row, m.statusChanged(ctx, row, p)
}

// statusChanged notifies the issue's watchers of its new status, unless the change is quiet.
func (m issueMutation) statusChanged(ctx context.Context, row sqlcdb.Issue, p Project) error {
	if m.quiet {
		return nil
	}
	watchers, err := m.watchers(ctx, row)
	if err != nil || len(watchers) == 0 {
		return err
	}
	// The notification names the status the issue moved to, as it was called then (A17-13).
	var status *string
	if def, err := m.boundWorkflow(ctx, p.ID, row.TypeKey, true); err == nil {
		if st, ok := flow.Status(def, row.Status); ok {
			status = &st.Name
		}
	} else if !errors.Is(err, ErrIssueWorkflow) {
		return err
	}
	return m.notifyWith(ctx, "status_changed", row.ID, p.ID, nil, watchers, status)
}

// applyTransition rechecks the condition, applies transition fields, runs the
// validator and warning checks, and writes the new status. Callers hold the
// issue lock and have resolved the edge from the issue's current status.
func (m issueMutation) applyTransition(ctx context.Context, row sqlcdb.Issue, p Project, edge api.WorkflowTransition,
	state transitionState, fields *api.IssueFieldValues, warnings *[]string,
) (sqlcdb.Issue, error) {
	if err := state.refused(ErrTransitionUnavailable, edge.Condition); err != nil {
		return row, err
	}
	if err := m.applyCustomFields(ctx, row, p.ID, fields, false); err != nil {
		return row, err
	}
	if fields != nil {
		if err := m.readTransitionFields(ctx, row.ID, &state); err != nil {
			return row, err
		}
	}
	if err := state.refused(ErrTransitionValidator, edge.Validator); err != nil {
		return row, err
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
	row, err := m.q.SetIssueWorkflowStatus(ctx, sqlcdb.SetIssueWorkflowStatusParams{WorkspaceID: m.workspace, ID: row.ID, Status: edge.To})
	if err != nil {
		return row, err
	}
	return row, m.statusChanged(ctx, row, p)
}

// statusHistoryLimit caps the status changes read for one issue's history.
const statusHistoryLimit = 500

// GetIssueStatusHistory lists the statuses the issue has been in, newest first (ADR 0093).
// Each recorded change starts a period; the status before the oldest recorded change ran
// from creation, unless that change came from the backfill (no from status) or older
// changes were cut off.
func (s *Service) GetIssueStatusHistory(ctx context.Context, actor, workspace, id uuid.UUID) (api.IssueStatusHistory, error) {
	history := api.IssueStatusHistory{Items: []api.IssueStatusPeriod{}}
	err := s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		row, p, err := getReadableIssue(ctx, q, actor, workspace, id, current.policy())
		if err != nil {
			return err
		}
		m := issueMutation{q: q, workspace: workspace, actor: actor, policy: current.policy()}
		def, err := m.boundWorkflow(ctx, p.ID, row.TypeKey, true)
		if err != nil && !errors.Is(err, ErrIssueWorkflow) {
			return err
		}
		changes, err := q.ListIssueStatusChanges(ctx, sqlcdb.ListIssueStatusChangesParams{WorkspaceID: workspace, IssueID: id, PageSize: statusHistoryLimit})
		if err != nil {
			return err
		}
		period := func(status string, entered time.Time, left *time.Time) api.IssueStatusPeriod {
			value := api.IssueStatusPeriod{Status: status, EnteredAt: entered, LeftAt: left}
			if st, ok := flow.Status(def, status); ok {
				value.StatusName, value.StatusCategory = &st.Name, &st.Category
			}
			return value
		}
		if len(changes) == 0 {
			history.Items = append(history.Items, period(row.Status, row.CreatedAt, nil))
			return nil
		}
		var left *time.Time
		for _, change := range changes {
			history.Items = append(history.Items, period(change.ToStatus, change.ChangedAt, left))
			left = &change.ChangedAt
		}
		if oldest := changes[len(changes)-1]; oldest.FromStatus != nil && len(changes) < statusHistoryLimit {
			history.Items = append(history.Items, period(*oldest.FromStatus, row.CreatedAt, &oldest.ChangedAt))
		}
		return nil
	})
	return history, err
}

package tenancy

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"schoty/internal/agentrun"
	"schoty/internal/api"
	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Agent runs and approvals (V4-3, ADR 0046). People queue runs of a published pipeline on
// an issue for an agent profile; the agent (its service identity, through an agent-scoped
// API token) claims, reports and completes them under a fenced lease (agent_protocol.go).

// maxAnswer bounds a question and its answer in characters (ADR 0077).
const maxAnswer = 8000

var (
	ErrAgentRunState        = errors.New("agent: the run is not in a state that allows this")
	ErrApprovalDecided      = errors.New("agent: the approval was already decided")
	ErrApprovalExpired      = errors.New("agent: the approval expired")
	ErrApprovalPending      = errors.New("agent: the run already waits for an approval")
	ErrAgentProfileDisabled = errors.New("agent: the profile is disabled")
	ErrAgentRunActive       = errors.New("agent: the issue already has an unfinished run of this pipeline by this profile")
	ErrAnswerRequired       = errors.New("agent: approving a question needs an answer")
	ErrAnswerNotAllowed     = errors.New("agent: only an approved question takes an answer")
	ErrNoPullRequest        = errors.New("agent: the run has no pull request")
	ErrPullRequestClosed    = errors.New("agent: the run's pull request is merged or closed")
	ErrFollowUpActive       = errors.New("agent: another run works on the pull request")
)

// Lease timing defaults (docs/08): agents heartbeat every minute and lose a lease after
// three minutes without one.
const (
	DefaultAgentHeartbeat = 60 * time.Second
	DefaultAgentLease     = 3 * time.Minute
	approvalLifetime      = 24 * time.Hour
	maxAgentJSON          = 16 << 10
)

// SetAgentLease overrides the heartbeat interval and lease length (SCHOTY_AGENT_*).
func (s *Service) SetAgentLease(heartbeat, lease time.Duration) {
	s.agentHeartbeat, s.agentLease = heartbeat, lease
}

func (s *Service) leaseTimes() (time.Duration, time.Duration) {
	h, l := s.agentHeartbeat, s.agentLease
	if h <= 0 {
		h = DefaultAgentHeartbeat
	}
	if l <= 0 {
		l = DefaultAgentLease
	}
	return h, l
}

func appendEvent(workspace uuid.UUID, kind, resource string, id uuid.UUID) sqlcdb.AppendTenantEventParams {
	return sqlcdb.AppendTenantEventParams{WorkspaceID: workspace, Type: kind, ResourceType: resource, ResourceID: id}
}

// agentRun is the stored run as the service works with it.
type agentRun struct {
	ID, ProjectID, IssueID, ProfileID, AgentUser, PipelineID, RequestedBy uuid.UUID
	PipelineVersion                                                       int32
	Def                                                                   agentrun.Definition
	State                                                                 string
	Fence                                                                 int64
	LeaseHash                                                             []byte
	LeaseExpires, ClaimedAt                                               *time.Time
	LastSeq                                                               int64
	Reservation                                                           *uuid.UUID
	Currency                                                              string
	EstimateMinor, EstimateTokens                                         int64
	Breached                                                              bool
}

func loadRun(ctx context.Context, q *tenantTx, workspace, id uuid.UUID, lock bool) (*agentRun, error) {
	query := `SELECT id, project_id, issue_id, profile_id, agent_user_id, pipeline_id, requested_by, pipeline_version, definition, state, fence,
		lease_hash, lease_expires_at, claimed_at, last_seq, reservation_id, currency, estimate_minor, estimate_tokens, budget_breached
		FROM agent_runs WHERE workspace_id = $1 AND id = $2`
	if lock {
		query += ` FOR UPDATE`
	}
	var r agentRun
	var def []byte
	err := q.tx.QueryRow(ctx, query, workspace, id).Scan(&r.ID, &r.ProjectID, &r.IssueID, &r.ProfileID, &r.AgentUser, &r.PipelineID, &r.RequestedBy,
		&r.PipelineVersion, &def, &r.State, &r.Fence, &r.LeaseHash, &r.LeaseExpires, &r.ClaimedAt, &r.LastSeq, &r.Reservation, &r.Currency,
		&r.EstimateMinor, &r.EstimateTokens, &r.Breached)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	} else if err != nil {
		return nil, err
	}
	return &r, json.Unmarshal(def, &r.Def)
}

// runChanged audits an action on a run and tells readers of its project to refetch it.
func runChanged(ctx context.Context, q *tenantTx, actor *uuid.UUID, meta AuditMeta, workspace, run uuid.UUID, action string, details map[string]any) error {
	if err := runAudited(ctx, q, actor, meta, workspace, run, action, details); err != nil {
		return err
	}
	return q.writer.Append(ctx, q.tx, appendEvent(workspace, "agent_run.changed", "agent_run", run))
}

func runAudited(ctx context.Context, q *tenantTx, actor *uuid.UUID, meta AuditMeta, workspace, run uuid.UUID, action string, details map[string]any) error {
	raw := []byte("{}")
	if details != nil {
		raw, _ = json.Marshal(details)
	}
	target, resource := run.String(), "agent_run"
	row := sqlcdb.InsertAuditParams{ActorUserID: actor, WorkspaceID: &workspace, Action: action, TargetType: &resource, TargetID: &target, Details: raw}
	meta.apply(&row)
	return q.InsertAudit(ctx, row)
}

// moveRun changes a run's state along the state machine. Ending a run settles or releases
// its budget reservation; ending it or leaving waiting_approval other than to running (an
// approval) cancels its pending approval.
func moveRun(ctx context.Context, q *tenantTx, workspace uuid.UUID, r *agentRun, to, reason string) error {
	if !agentrun.CanTransition(r.State, to) {
		return ErrAgentRunState
	}
	cancelApprovals := agentrun.Terminal(to) || r.State == agentrun.WaitingApproval && to != agentrun.Running
	if _, err := q.tx.Exec(ctx, `UPDATE agent_runs SET state = $3, error = COALESCE(NULLIF($4, ''), error),
		finished_at = CASE WHEN $5 THEN now() END, updated_at = now(), version = version + 1 WHERE workspace_id = $1 AND id = $2`,
		workspace, r.ID, to, truncate(reason, 2000), agentrun.Terminal(to)); err != nil {
		return err
	}
	r.State = to
	if err := runPushed(ctx, q, workspace, r); err != nil {
		return err
	}
	if cancelApprovals {
		if err := cancelPendingApprovals(ctx, q, workspace, r.ID); err != nil {
			return err
		}
	}
	if !agentrun.Terminal(to) {
		return nil
	}
	return finishReservation(ctx, q, workspace, r)
}

func cancelPendingApprovals(ctx context.Context, q *tenantTx, workspace, run uuid.UUID) error {
	_, err := q.tx.Exec(ctx, `UPDATE agent_approvals SET state = 'canceled' WHERE workspace_id = $1 AND run_id = $2 AND state = 'pending'`, workspace, run)
	return err
}

// finishReservation settles the run's open reservation with the usage reported against it
// (unknown cost stays null), or releases it when nothing was reported.
func finishReservation(ctx context.Context, q *tenantTx, workspace uuid.UUID, r *agentRun) error {
	if r.Reservation == nil {
		return nil
	}
	var n, tokens int64
	var minor *int64
	if err := q.tx.QueryRow(ctx, `SELECT count(*), LEAST(coalesce(sum(input_tokens + output_tokens), 0), 4611686018427387903)::bigint,
		CASE WHEN bool_or(cost_minor IS NULL) THEN NULL ELSE LEAST(coalesce(sum(cost_minor), 0), 4611686018427387903)::bigint END
		FROM agent_run_usage WHERE workspace_id = $1 AND run_id = $2 AND reservation_id = $3`, workspace, r.ID, *r.Reservation).Scan(&n, &tokens, &minor); err != nil {
		return err
	}
	var err error
	if n == 0 {
		err = Release(ctx, q.tx, workspace, *r.Reservation)
	} else {
		err = Settle(ctx, q.tx, workspace, *r.Reservation, minor, &tokens)
	}
	if errors.Is(err, ErrNotFound) {
		return nil // already settled
	}
	return err
}

func truncate(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	return string([]rune(s)[:n])
}

// notifyRun notifies people about a run on its issue, from the agent's identity unless
// actor is set. Recipients who cannot read the issue get nothing.
func notifyRun(ctx context.Context, q *tenantTx, workspace uuid.UUID, r *agentRun, kind, message string, actor *uuid.UUID, recipients ...uuid.UUID) error {
	from := r.AgentUser
	if actor != nil {
		from = *actor
	}
	m := issueMutation{q: q, actor: from, workspace: workspace}
	message = truncate(message, 500)
	return m.notifyWith(ctx, kind, r.IssueID, r.ProjectID, nil, recipients, &message)
}

// --- queueing (REST and automation) ---

// queuePlan is a checked request to queue a run.
type queuePlan struct {
	issue                       sqlcdb.Issue
	project                     Project
	profile                     api.AgentProfile
	pipelineID                  uuid.UUID
	pipelineName                string
	version                     int32
	def                         agentrun.Definition
	issueKey                    string
	estimateMinor, estimateToks int64
	currency                    *string
	followUp                    followUp
	followCI                    bool
}

// followUp is the earlier run whose pull request a run goes on with, and what the person
// asked for (ADR 0199); zero for any other run. Without a pull request the earlier one was
// merged, and the run opens its own (ADR 0207).
type followUp struct {
	of           *uuid.UUID
	prURL        *string
	prNumber     *int32
	instructions *string
}

// planAgentRun applies every check of the queue operation as m.actor, without writing:
// the actor contributes to the issue's project; the profile is enabled, has every
// capability the pipeline needs, and its service identity can edit issues in the project;
// the pipeline is published in that project.
func (m issueMutation) planAgentRun(ctx context.Context, issue, pipeline, profile uuid.UUID) (queuePlan, error) {
	var plan queuePlan
	row, p, err := m.readIssue(ctx, issue)
	if err != nil {
		return plan, err
	}
	if !p.Policy.CanMutateIssues() {
		return plan, ErrForbidden
	}
	plan.issue, plan.project, plan.issueKey = row, p, fmt.Sprintf("%s-%d", p.Key, row.Number)
	plan.profile, err = getAgentProfile(ctx, m.q, m.workspace, profile, true)
	switch {
	case errors.Is(err, ErrNotFound):
		return plan, IssueFieldError{Field: "agentProfileId", Code: "not_found"}
	case err != nil:
		return plan, err
	case !plan.profile.Enabled:
		return plan, IssueFieldError{Field: "agentProfileId", Code: "disabled"}
	case !plan.profile.ServiceIdentityActive:
		return plan, IssueFieldError{Field: "agentProfileId", Code: "identity_disabled"}
	}
	if ok, err := canEditIssuesAs(ctx, m.q, plan.profile.ServiceIdentityId, m.workspace, p.ID); err != nil {
		return plan, err
	} else if !ok {
		return plan, IssueFieldError{Field: "agentProfileId", Code: "no_project_access"}
	}
	var raw []byte
	var version *int32
	err = m.q.tx.QueryRow(ctx, `SELECT pl.name, pl.published_version, v.definition FROM pipelines pl
		LEFT JOIN pipeline_versions v ON (v.workspace_id, v.pipeline_id, v.number) = (pl.workspace_id, pl.id, pl.published_version)
		WHERE pl.workspace_id = $1 AND pl.project_id = $2 AND pl.id = $3`, m.workspace, p.ID, pipeline).Scan(&plan.pipelineName, &version, &raw)
	if errors.Is(err, pgx.ErrNoRows) {
		return plan, IssueFieldError{Field: "pipelineId", Code: "not_found"}
	} else if err != nil {
		return plan, err
	}
	if version == nil {
		return plan, IssueFieldError{Field: "pipelineId", Code: "unpublished"}
	}
	plan.version = *version
	if err := json.Unmarshal(raw, &plan.def); err != nil {
		return plan, err
	}
	for _, c := range plan.def.Capabilities() {
		if !slices.Contains(plan.profile.Capabilities, c) {
			return plan, IssueFieldError{Field: "agentProfileId", Code: "missing_capability",
				Message: fmt.Sprintf("Does not have the %q capability this pipeline needs. Choose another agent, or add the capability to its profile", c)}
		}
	}
	plan.pipelineID = pipeline
	return plan, nil
}

// queueAgentRun stores a planned run: it reserves the estimate against every applicable
// budget, snapshots the pipeline version, and asks for a start approval when the profile
// requires one. It returns the run id.
func (m issueMutation) queueAgentRun(ctx context.Context, plan queuePlan, automationRun *uuid.UUID, meta AuditMeta) (uuid.UUID, error) {
	// One unfinished run per issue, profile and pipeline, so an agent's own writes cannot
	// queue it again in a loop (the issue row is locked by planAgentRun). Unknown counts as
	// unfinished: its adapter may still be working.
	var active bool
	if err := m.q.tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM agent_runs WHERE workspace_id = $1 AND issue_id = $2 AND profile_id = $3 AND pipeline_id = $4
		AND state NOT IN ('succeeded', 'failed', 'canceled'))`, m.workspace, plan.issue.ID, plan.profile.Id, plan.pipelineID).Scan(&active); err != nil {
		return uuid.Nil, err
	} else if active {
		return uuid.Nil, ErrAgentRunActive
	}
	agent := plan.profile.ServiceIdentityId
	scopes := BudgetScopes{Project: &plan.project.ID, User: &m.actor, Agent: &agent}
	currency := "USD"
	if plan.currency != nil {
		currency = *plan.currency
	} else if err := m.q.tx.QueryRow(ctx, `SELECT currency FROM ai_budgets b WHERE `+applicableBudgets+` AND limit_minor IS NOT NULL ORDER BY id LIMIT 1`,
		m.workspace, scopes.Project, scopes.User, scopes.Agent).Scan(&currency); err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return uuid.Nil, err
	}
	reservation, err := Reserve(ctx, m.q.tx, m.workspace, SubjectAgentRun, uuid.Must(uuid.NewV7()), scopes,
		Estimate{Minor: plan.estimateMinor, Tokens: plan.estimateToks, Currency: currency})
	if err != nil {
		return uuid.Nil, err
	}
	state := agentrun.Ready
	if plan.profile.StartApproval {
		state = agentrun.Queued
	}
	def, _ := json.Marshal(plan.def)
	var id uuid.UUID
	if err := m.q.tx.QueryRow(ctx, `INSERT INTO agent_runs (workspace_id, project_id, issue_id, profile_id, agent_user_id, pipeline_id, pipeline_version, definition,
		requested_by, automation_run_id, state, reservation_id, currency, estimate_minor, estimate_tokens, follow_up_of, instructions, pull_request_url, pull_request_number, follow_ci)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20) RETURNING id`,
		m.workspace, plan.project.ID, plan.issue.ID, plan.profile.Id, agent, plan.pipelineID, plan.version, def, m.actor, automationRun, state, reservation,
		currency, plan.estimateMinor, plan.estimateToks, plan.followUp.of, plan.followUp.instructions, plan.followUp.prURL, plan.followUp.prNumber, plan.followCI).Scan(&id); err != nil {
		return uuid.Nil, err
	}
	for i, st := range plan.def.Stages {
		if _, err := m.q.tx.Exec(ctx, `INSERT INTO agent_run_stages (workspace_id, run_id, stage_id, position) VALUES ($1, $2, $3, $4)`, m.workspace, id, st.ID, i); err != nil {
			return uuid.Nil, err
		}
	}
	if state == agentrun.Queued {
		if err := startApproval(ctx, m.q, m.workspace, id, plan.project.ID, m.actor, plan.pipelineID, plan.version, plan.profile.Id, plan.issueKey,
			plan.pipelineName, plan.profile.DisplayName); err != nil {
			return uuid.Nil, err
		}
	}
	return id, runChanged(ctx, m.q, &m.actor, meta, m.workspace, id, "agent_run.queued", map[string]any{"issueId": plan.issue.ID, "pipelineId": plan.pipelineID,
		"pipelineVersion": plan.version, "agentProfileId": plan.profile.Id, "state": state, "automationRunId": automationRun,
		"estimateMinor": plan.estimateMinor, "estimateTokens": plan.estimateToks, "currency": currency, "followUpOf": plan.followUp.of, "followCi": plan.followCI})
}

func startApproval(ctx context.Context, q *tenantTx, workspace, run, project, requester, pipeline uuid.UUID, version int32, profile uuid.UUID, key, pipelineName, agentName string) error {
	payload := map[string]any{"pipelineId": pipeline, "pipelineVersion": version, "agentProfileId": profile, "issueKey": key}
	var follows, merged, followCI bool
	var pr, instructions *string
	if err := q.tx.QueryRow(ctx, `SELECT r.follow_up_of IS NOT NULL, r.pull_request_url IS NULL, coalesce(r.pull_request_url, e.pull_request_url), r.instructions, r.follow_ci
		FROM agent_runs r LEFT JOIN agent_runs e ON (e.workspace_id, e.id) = (r.workspace_id, r.follow_up_of) WHERE r.workspace_id = $1 AND r.id = $2`,
		workspace, run).Scan(&follows, &merged, &pr, &instructions, &followCI); err != nil {
		return err
	}
	if follows { // what the approver lets the agent go on with (ADR 0199)
		payload["pullRequest"], payload["instructions"] = pr, instructions
		if merged {
			payload["merged"] = true
		}
	}
	if followCI {
		payload["followCi"] = true
	}
	_, err := insertApproval(ctx, q, workspace, run, project, nil, "start", "Start "+pipelineName+" by "+agentName+" on "+key, payload, false, requester)
	return err
}

func insertApproval(ctx context.Context, q *tenantTx, workspace, run, project uuid.UUID, stage *string, kind, summary string, payload map[string]any, revisable bool, requester uuid.UUID) (uuid.UUID, error) {
	if payload == nil {
		payload = map[string]any{}
	}
	raw, err := json.Marshal(payload) // map keys are sorted: a canonical encoding
	if err != nil {
		return uuid.Nil, err
	}
	hash := sha256.Sum256(raw)
	var id uuid.UUID
	err = q.tx.QueryRow(ctx, `INSERT INTO agent_approvals (workspace_id, run_id, project_id, stage_id, kind, summary, payload, payload_hash, requested_by, expires_at, revisable)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now() + make_interval(secs => $10), $11) RETURNING id`,
		workspace, run, project, stage, kind, truncate(summary, 1000), raw, hash[:], requester, approvalLifetime.Seconds(), revisable).Scan(&id)
	if isUniqueViolation(err) {
		return id, ErrApprovalPending
	}
	return id, err
}

// QueueAgentRun queues a run on an issue (REST).
func (s *Service) QueueAgentRun(ctx context.Context, actor, workspace, issue uuid.UUID, meta AuditMeta, in api.AgentRunQueue) (api.AgentRun, error) {
	var out api.AgentRun
	var est api.AgentBudgetEstimate
	if in.BudgetEstimate != nil {
		est = *in.BudgetEstimate
	}
	if est.Minor != nil && (*est.Minor < 0 || *est.Minor > MaxAgentAmount) || est.Tokens != nil && (*est.Tokens < 0 || *est.Tokens > MaxAgentAmount) {
		return out, IssueFieldError{Field: "budgetEstimate", Code: "out_of_range"}
	}
	if est.Currency != nil && !currencyPattern.MatchString(*est.Currency) {
		return out, IssueFieldError{Field: "budgetEstimate.currency", Code: "invalid"}
	}
	err := s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		m := issueMutation{q: q, actor: actor, workspace: workspace, policy: current.policy()}
		plan, err := m.planAgentRun(ctx, issue, in.PipelineId, in.AgentProfileId)
		if err != nil {
			return err
		}
		plan.estimateMinor, plan.estimateToks, plan.currency = deref(est.Minor), deref(est.Tokens), est.Currency
		plan.followCI = deref(in.FollowCi)
		id, err := m.queueAgentRun(ctx, plan, nil, meta)
		if err != nil {
			return err
		}
		out, err = s.runDetail(ctx, q, workspace, id)
		return err
	})
	return out, err
}

// FollowUpAgentRun queues a run that goes on with the pull request of a finished run (ADR
// 0199), by the same agent unless another is named, under every check of a new run. After a
// merge it asks for further changes, which go into a pull request of their own (ADR 0207).
func (s *Service) FollowUpAgentRun(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta, in api.AgentRunFollowUp) (api.AgentRun, error) {
	var out api.AgentRun
	next := followUp{of: &id}
	if text := strings.TrimSpace(deref(in.Instructions)); text != "" {
		if utf8.RuneCountInString(text) > maxAnswer || strings.ContainsRune(text, 0) {
			return out, IssueFieldError{Field: "instructions", Code: "invalid"}
		}
		next.instructions = &text
	}
	err := s.inHumanRun(ctx, actor, workspace, id, false, func(q *tenantTx, current Workspace, r *agentRun) error {
		m := issueMutation{q: q, actor: actor, workspace: workspace, policy: current.policy()}
		profile := r.ProfileID
		if in.AgentProfileId != nil {
			profile = *in.AgentProfileId
		}
		plan, err := m.planAgentRun(ctx, r.IssueID, r.PipelineID, profile)
		if err != nil {
			return err
		}
		// The issue is locked now, then the run: the lock order of a move between projects.
		if r, err = loadRun(ctx, q, workspace, id, true); err != nil {
			return err
		}
		if !agentrun.Terminal(r.State) {
			return ErrAgentRunState
		}
		var closed, merged, active bool
		if err := q.tx.QueryRow(ctx, `SELECT r.pull_request_url, r.pull_request_number,
			EXISTS (SELECT 1 FROM git_links l WHERE l.workspace_id = r.workspace_id AND l.issue_id = r.issue_id AND l.kind = 'pull_request'
				AND l.url = r.pull_request_url AND l.state = 'closed'),
			EXISTS (SELECT 1 FROM git_links l WHERE l.workspace_id = r.workspace_id AND l.issue_id = r.issue_id AND l.kind = 'pull_request'
				AND l.url = r.pull_request_url AND l.state = 'merged'),
			EXISTS (SELECT 1 FROM agent_runs o WHERE o.workspace_id = r.workspace_id AND o.issue_id = r.issue_id
				AND (o.pull_request_url = r.pull_request_url OR o.follow_up_of = r.id) AND o.state NOT IN ('succeeded', 'failed', 'canceled'))
			FROM agent_runs r WHERE r.workspace_id = $1 AND r.id = $2`, workspace, id).Scan(&next.prURL, &next.prNumber, &closed, &merged, &active); err != nil {
			return err
		}
		switch {
		case next.prURL == nil || next.prNumber == nil:
			return ErrNoPullRequest
		case closed:
			return ErrPullRequestClosed
		case active:
			return ErrFollowUpActive
		case merged && next.instructions == nil: // no failed check is left to fix
			return IssueFieldError{Field: "instructions", Code: "required"}
		case merged:
			next.prURL, next.prNumber = nil, nil
		}
		plan.estimateMinor, plan.estimateToks, plan.currency, plan.followUp = r.EstimateMinor, r.EstimateTokens, &r.Currency, next
		plan.followCI = deref(in.FollowCi)
		run, err := m.queueAgentRun(ctx, plan, nil, meta)
		if err != nil {
			return err
		}
		out, err = s.runDetail(ctx, q, workspace, run)
		return err
	})
	return out, err
}

// --- reading ---

// runStale is a run whose agent holds a lease but stopped sending heartbeats.
const runStale = `(r.state IN ('leased', 'running', 'waiting_approval', 'cancel_requested') AND coalesce(r.heartbeat_at, r.claimed_at) < now() - make_interval(secs => $2))`

// runGroup is the AgentRunGroup of a run: what needs a person first, then what is done. A queued run waits for its start approval.
const runGroup = `CASE WHEN r.state IN ('queued', 'waiting_approval', 'failed', 'unknown') OR ` + runStale + ` OR r.budget_breached THEN 'attention'
	WHEN r.state IN ('succeeded', 'canceled') THEN 'finished' ELSE 'active' END`

const runSummaryColumns = `r.id, r.project_id, r.issue_id, p.key || '-' || i.number, i.title, r.profile_id, ap.display_name, ap.avatar_color,
	r.pipeline_id, pl.name, r.pipeline_version, r.state,
	` + runStale + `,
	r.requested_by, r.automation_run_id, r.follow_up_of, r.instructions, r.follow_ci, r.pull_request_url, r.pull_request_number, r.budget_breached,
	EXISTS (SELECT 1 FROM agent_run_usage u WHERE u.workspace_id = r.workspace_id AND u.run_id = r.id AND u.cost_minor IS NULL), r.error, r.created_at, r.updated_at, r.finished_at, r.version ` + runTables

const runTables = `FROM agent_runs r JOIN issues i ON (i.workspace_id, i.id) = (r.workspace_id, r.issue_id) JOIN projects p ON (p.workspace_id, p.id) = (i.workspace_id, i.project_id)
	JOIN agent_profiles ap ON (ap.workspace_id, ap.id) = (r.workspace_id, r.profile_id) JOIN pipelines pl ON (pl.workspace_id, pl.id) = (r.workspace_id, r.pipeline_id)`

func scanRunSummary(row pgx.CollectableRow) (api.AgentRun, error) {
	var v api.AgentRun
	err := row.Scan(&v.Id, &v.ProjectId, &v.IssueId, &v.IssueKey, &v.IssueTitle, &v.AgentProfileId, &v.AgentName, &v.AvatarColor, &v.PipelineId,
		&v.PipelineName, &v.PipelineVersion, &v.State, &v.Stale, &v.RequestedBy, &v.AutomationRunId, &v.FollowUpOf, &v.Instructions, &v.FollowCi, &v.PullRequestUrl, &v.PullRequestNumber,
		&v.BudgetBreached, &v.CostUnknown, &v.Error, &v.CreatedAt, &v.UpdatedAt, &v.FinishedAt, &v.Version)
	return v, err
}

const approvalColumns = `a.id, a.run_id, a.project_id, r.issue_id, p.key || '-' || i.number, ap.display_name, a.stage_id, a.kind, a.summary, a.payload,
	a.payload_hash, a.state, a.requested_by, a.expires_at, a.decided_by, a.decided_at, a.comment, a.answer, a.created_at, a.revisable, ap.merge_policy
	FROM agent_approvals a JOIN agent_runs r ON (r.workspace_id, r.id) = (a.workspace_id, a.run_id)
	JOIN issues i ON (i.workspace_id, i.id) = (r.workspace_id, r.issue_id) JOIN projects p ON (p.workspace_id, p.id) = (i.workspace_id, i.project_id)
	JOIN agent_profiles ap ON (ap.workspace_id, ap.id) = (r.workspace_id, r.profile_id)`

func scanApproval(row pgx.CollectableRow) (api.Approval, error) {
	var v api.Approval
	var payload, hash []byte
	var name string
	var merge api.AgentMergePolicy
	if err := row.Scan(&v.Id, &v.RunId, &v.ProjectId, &v.IssueId, &v.IssueKey, &name, &v.StageId, &v.Kind, &v.Summary, &payload, &hash, &v.State,
		&v.RequestedBy, &v.ExpiresAt, &v.DecidedBy, &v.DecidedAt, &v.Comment, &v.Answer, &v.CreatedAt, &v.Revisable, &merge); err != nil {
		return v, err
	}
	v.AgentName, v.PayloadHash, v.MergePolicy = &name, hex.EncodeToString(hash), &merge
	return v, json.Unmarshal(payload, &v.Payload)
}

func (s *Service) leaseSeconds() float64 {
	_, l := s.leaseTimes()
	return l.Seconds()
}

func (s *Service) runSummary(ctx context.Context, q *tenantTx, workspace, id uuid.UUID) (api.AgentRun, error) {
	rows, err := q.tx.Query(ctx, `SELECT `+runSummaryColumns+` WHERE r.workspace_id = $1 AND r.id = $3`, workspace, s.leaseSeconds(), id)
	if err != nil {
		return api.AgentRun{}, err
	}
	v, err := pgx.CollectExactlyOneRow(rows, scanRunSummary)
	if errors.Is(err, pgx.ErrNoRows) {
		err = ErrNotFound
	}
	return v, err
}

func runStages(ctx context.Context, q *tenantTx, workspace uuid.UUID, r *agentRun) ([]api.AgentRunStage, error) {
	rows, err := q.tx.Query(ctx, `SELECT stage_id, state, attempts, started_at, finished_at FROM agent_run_stages
		WHERE workspace_id = $1 AND run_id = $2 ORDER BY position`, workspace, r.ID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (api.AgentRunStage, error) {
		var v api.AgentRunStage
		if err := row.Scan(&v.Id, &v.State, &v.Attempts, &v.StartedAt, &v.FinishedAt); err != nil {
			return v, err
		}
		st, _ := r.Def.Stage(v.Id)
		v.Name, v.Capability, v.Approval = st.Name, st.Capability, st.Approval
		return v, nil
	})
}

func runApprovals(ctx context.Context, q *tenantTx, workspace, run uuid.UUID) ([]api.Approval, error) {
	rows, err := q.tx.Query(ctx, `SELECT `+approvalColumns+` WHERE a.workspace_id = $1 AND a.run_id = $2 ORDER BY a.id`, workspace, run)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, scanApproval)
}

// runDetail is a run with stages, approvals, usage, budget and lease (no secret).
func (s *Service) runDetail(ctx context.Context, q *tenantTx, workspace, id uuid.UUID) (api.AgentRun, error) {
	v, err := s.runSummary(ctx, q, workspace, id)
	if err != nil {
		return v, err
	}
	r, err := loadRun(ctx, q, workspace, id, false)
	if err != nil {
		return v, err
	}
	stages, err := runStages(ctx, q, workspace, r)
	if err != nil {
		return v, err
	}
	approvals, err := runApprovals(ctx, q, workspace, id)
	if err != nil {
		return v, err
	}
	u := api.AgentRunUsage{Currency: r.Currency, EstimateMinor: r.EstimateMinor, EstimateTokens: r.EstimateTokens}
	var cost *int64
	if err := q.tx.QueryRow(ctx, `SELECT LEAST(coalesce(sum(input_tokens), 0), 4611686018427387903)::bigint, LEAST(coalesce(sum(output_tokens), 0), 4611686018427387903)::bigint,
		CASE WHEN bool_or(cost_minor IS NULL) THEN NULL ELSE LEAST(coalesce(sum(cost_minor), 0), 4611686018427387903)::bigint END, coalesce(bool_or(cost_minor IS NULL), false)
		FROM agent_run_usage WHERE workspace_id = $1 AND run_id = $2`, workspace, id).Scan(&u.InputTokens, &u.OutputTokens, &cost, &u.CostUnknown); err != nil {
		return v, err
	}
	u.CostMinor = cost
	if r.Reservation != nil {
		var status api.AgentRunUsageReservation
		if err := q.tx.QueryRow(ctx, `SELECT status FROM ai_reservations WHERE workspace_id = $1 AND id = $2`, workspace, *r.Reservation).Scan(&status); err == nil {
			u.Reservation = &status
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return v, err
		}
	}
	lease := api.AgentRunLease{Fence: r.Fence, ClaimedAt: r.ClaimedAt, ExpiresAt: r.LeaseExpires}
	var outputs []byte
	if err := q.tx.QueryRow(ctx, `SELECT heartbeat_at, outputs FROM agent_runs WHERE workspace_id = $1 AND id = $2`, workspace, id).Scan(&lease.HeartbeatAt, &outputs); err != nil {
		return v, err
	}
	if outputs != nil {
		if err := json.Unmarshal(outputs, &v.Outputs); err != nil {
			return v, err
		}
	}
	v.Stages, v.Approvals, v.Usage, v.Lease, v.LastSeq = &stages, &approvals, &u, &lease, &r.LastSeq
	return v, nil
}

// AgentRunFilter narrows a run list.
type AgentRunFilter struct {
	State, Group                *string
	Project, Issue, Profile     *uuid.UUID
	Cursor                      *string
	Limit                       int32
	OwnProfile                  bool // an agent token: only runs of the actor's own profile
	ReadableOnly, Contributable bool
}

// ListAgentRuns lists runs in projects the actor can read, newest first, or, for an
// agent, the runs of the profile its identity has.
func (s *Service) ListAgentRuns(ctx context.Context, actor, workspace uuid.UUID, f AgentRunFilter) (api.AgentRunList, error) {
	out := api.AgentRunList{Items: []api.AgentRun{}}
	after, err := pageStart(f.Cursor, f.Limit)
	if err != nil {
		return out, err
	}
	if f.State != nil && !slices.Contains(agentrun.States, *f.State) {
		return out, IssueFieldError{Field: "state", Code: "invalid"}
	}
	if f.Group != nil && !api.AgentRunGroup(*f.Group).Valid() {
		return out, IssueFieldError{Field: "group", Code: "invalid"}
	}
	err = s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		projects, _, err := issueProjects(ctx, q, actor, workspace, current.policy(), nil, false)
		if err != nil {
			return err
		}
		var cursor *uuid.UUID
		if after != uuid.Nil {
			cursor = &after
		}
		const matching = ` WHERE r.workspace_id = $1 AND r.project_id = ANY($3)
			AND ($4::text IS NULL OR r.state = $4) AND ($5::uuid IS NULL OR r.project_id = $5) AND ($6::uuid IS NULL OR r.issue_id = $6)
			AND ($7::uuid IS NULL OR r.profile_id = $7) AND (NOT $8 OR ap.service_identity_id = $9)`
		args := []any{workspace, s.leaseSeconds(), projects, f.State, f.Project, f.Issue, f.Profile, f.OwnProfile, actor}
		rows, err := q.tx.Query(ctx, `SELECT `+runSummaryColumns+matching+` AND ($10::uuid IS NULL OR r.id < $10) AND ($11::text IS NULL OR `+runGroup+` = $11)
			ORDER BY r.id DESC LIMIT $12`, append(slices.Clone(args), cursor, f.Group, f.Limit+1)...)
		if err != nil {
			return err
		}
		items, err := pgx.CollectRows(rows, scanRunSummary)
		if err != nil {
			return err
		}
		if len(items) > int(f.Limit) {
			items = items[:f.Limit]
			out.NextCursor = encodeCursor(items[len(items)-1].Id)
		}
		if len(items) > 0 {
			out.Items = items
		}
		counts := map[string]int64{}
		rows, err = q.tx.Query(ctx, `SELECT `+runGroup+`, count(*) `+runTables+matching+` GROUP BY 1`, args...)
		if err != nil {
			return err
		}
		var group string
		var n int64
		if _, err := pgx.ForEachRow(rows, []any{&group, &n}, func() error { counts[group] = n; return nil }); err != nil {
			return err
		}
		out.GroupCounts = &struct {
			Active    int64 `json:"active"`
			Attention int64 `json:"attention"`
			Finished  int64 `json:"finished"`
		}{Active: counts["active"], Attention: counts["attention"], Finished: counts["finished"]}
		return nil
	})
	return out, err
}

// ListIssueAgentRuns lists the runs on an issue the actor can read.
func (s *Service) ListIssueAgentRuns(ctx context.Context, actor, workspace, issue uuid.UUID) ([]api.AgentRun, error) {
	out := []api.AgentRun{}
	err := s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		row, err := q.GetIssue(ctx, sqlcdb.GetIssueParams{WorkspaceID: workspace, ID: issue})
		if err != nil {
			return missingIssue(err)
		}
		if row.DeletedAt != nil {
			return ErrNotFound
		}
		if _, err := getProject(ctx, q, actor, workspace, row.ProjectID, current.policy()); err != nil {
			return err
		}
		rows, err := q.tx.Query(ctx, `SELECT `+runSummaryColumns+` WHERE r.workspace_id = $1 AND r.issue_id = $3 ORDER BY r.id DESC LIMIT 100`, workspace, s.leaseSeconds(), issue)
		if err != nil {
			return err
		}
		out, err = pgx.CollectRows(rows, scanRunSummary)
		return err
	})
	return out, err
}

// inHumanRun runs fn on a locked run in a project the actor can read (contribute to, with
// write). Others get not found (unreadable) or forbidden.
func (s *Service) inHumanRun(ctx context.Context, actor, workspace, id uuid.UUID, write bool, fn func(*tenantTx, Workspace, *agentRun) error) error {
	return s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		r, err := loadRun(ctx, q, workspace, id, write)
		if err != nil {
			return err
		}
		p, err := getProject(ctx, q, actor, workspace, r.ProjectID, current.policy())
		if err != nil {
			return err
		}
		if write && !p.Policy.CanMutateIssues() {
			return ErrForbidden
		}
		return fn(q, current, r)
	})
}

func (s *Service) GetAgentRun(ctx context.Context, actor, workspace, id uuid.UUID) (api.AgentRun, error) {
	var out api.AgentRun
	err := s.inHumanRun(ctx, actor, workspace, id, false, func(q *tenantTx, _ Workspace, _ *agentRun) error {
		var err error
		out, err = s.runDetail(ctx, q, workspace, id)
		return err
	})
	return out, err
}

func (s *Service) ListAgentRunEvents(ctx context.Context, actor, workspace, id uuid.UUID, after int64, limit int32) (api.AgentRunEventList, error) {
	out := api.AgentRunEventList{Items: []api.AgentRunEvent{}}
	if limit < 1 || limit > 100 || after < 0 {
		return out, ErrInvalidPage
	}
	err := s.inHumanRun(ctx, actor, workspace, id, false, func(q *tenantTx, _ Workspace, _ *agentRun) error {
		rows, err := q.tx.Query(ctx, `SELECT seq, stage_id, stage_state, message, artifacts, pull_request, created_at FROM agent_run_events
			WHERE workspace_id = $1 AND run_id = $2 AND seq > $3 ORDER BY seq LIMIT $4`, workspace, id, after, limit+1)
		if err != nil {
			return err
		}
		if out.Items, err = pgx.CollectRows(rows, scanRunEvent); err != nil {
			return err
		}
		if len(out.Items) > int(limit) {
			out.Items, out.HasMore = out.Items[:limit], true
		}
		// Whoever reads the run reads all of its events, so they are counted as they are (ADR 0210).
		var total int64
		if err := q.tx.QueryRow(ctx, `SELECT count(*) FROM agent_run_events WHERE workspace_id = $1 AND run_id = $2`, workspace, id).Scan(&total); err != nil {
			return err
		}
		out.Total = &total
		return nil
	})
	return out, err
}

func scanRunEvent(row pgx.CollectableRow) (api.AgentRunEvent, error) {
	var v api.AgentRunEvent
	var artifacts, pr []byte
	if err := row.Scan(&v.Seq, &v.StageId, &v.StageState, &v.Message, &artifacts, &pr, &v.CreatedAt); err != nil {
		return v, err
	}
	if err := json.Unmarshal(artifacts, &v.Artifacts); err != nil {
		return v, err
	}
	if pr != nil {
		v.PullRequest = &api.AgentPullRequest{}
		return v, json.Unmarshal(pr, v.PullRequest)
	}
	return v, nil
}

// --- human control ---

// CancelAgentRun cancels a run that no agent holds, or asks the agent holding it to stop.
func (s *Service) CancelAgentRun(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta) (api.AgentRun, error) {
	var out api.AgentRun
	err := s.inHumanRun(ctx, actor, workspace, id, true, func(q *tenantTx, _ Workspace, r *agentRun) error {
		to, action := agentrun.Canceled, "agent_run.canceled"
		if agentrun.HoldsLease(r.State) {
			to, action = agentrun.CancelRequested, "agent_run.cancel_requested"
		}
		if r.State == agentrun.CancelRequested {
			return ErrAgentRunState
		}
		if err := moveRun(ctx, q, workspace, r, to, ""); err != nil {
			return err
		}
		if err := runChanged(ctx, q, &actor, meta, workspace, id, action, nil); err != nil {
			return err
		}
		var err error
		out, err = s.runDetail(ctx, q, workspace, id)
		return err
	})
	return out, err
}

// DeleteAgentRun removes a failed or canceled run and everything stored under it (ADR 0203). Its reservation was settled
// when it ended, so what it spent still counts. The audit log keeps what the run was.
func (s *Service) DeleteAgentRun(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta) error {
	return s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		r, err := loadRun(ctx, q, workspace, id, true)
		if err != nil {
			return err
		}
		p, err := getProject(ctx, q, actor, workspace, r.ProjectID, current.policy())
		if err != nil {
			return err
		}
		if !p.Policy.CanAdminister() {
			return ErrForbidden
		}
		if r.State != agentrun.Failed && r.State != agentrun.Canceled {
			return ErrAgentRunState
		}
		var deleted bool
		if err := q.tx.QueryRow(ctx, `SELECT delete_agent_run($1, $2)`, workspace, id).Scan(&deleted); err != nil {
			return err
		} else if !deleted {
			return ErrAgentRunState
		}
		details := map[string]any{"state": r.State, "issueId": r.IssueID, "projectId": r.ProjectID, "agentProfileId": r.ProfileID, "requestedBy": r.RequestedBy}
		if err := runAudited(ctx, q, &actor, meta, workspace, id, "agent_run.deleted", details); err != nil {
			return err
		}
		// Not agent_run.changed: who may receive that is read from the run.
		return q.writer.Append(ctx, q.tx, appendEvent(workspace, "project.agent_runs_changed", "project", r.ProjectID))
	})
}

// RequeueAgentRun puts a failed or unknown run back in the queue under a new fence. The
// profile and its identity are checked again; a finished reservation is replaced by a
// new one for the run's estimate; approvals still pending from the old claim are canceled.
func (s *Service) RequeueAgentRun(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta) (api.AgentRun, error) {
	var out api.AgentRun
	err := s.inHumanRun(ctx, actor, workspace, id, true, func(q *tenantTx, _ Workspace, r *agentRun) error {
		if r.State != agentrun.Failed && r.State != agentrun.Unknown {
			return ErrAgentRunState
		}
		profile, err := getAgentProfile(ctx, q, workspace, r.ProfileID, false)
		if err != nil {
			return err
		}
		if !profile.Enabled || !profile.ServiceIdentityActive {
			return IssueFieldError{Field: "agentProfileId", Code: "disabled"}
		}
		if ok, err := canEditIssuesAs(ctx, q, profile.ServiceIdentityId, workspace, r.ProjectID); err != nil {
			return err
		} else if !ok {
			return IssueFieldError{Field: "agentProfileId", Code: "no_project_access"}
		}
		var status string
		if r.Reservation != nil {
			if err := q.tx.QueryRow(ctx, `SELECT status FROM ai_reservations WHERE workspace_id = $1 AND id = $2`, workspace, *r.Reservation).Scan(&status); err != nil && !errors.Is(err, pgx.ErrNoRows) {
				return err
			}
		}
		reservation := r.Reservation
		if status != "reserved" {
			agent := profile.ServiceIdentityId
			res, err := Reserve(ctx, q.tx, workspace, SubjectAgentRun, uuid.Must(uuid.NewV7()), BudgetScopes{Project: &r.ProjectID, User: &actor, Agent: &agent},
				Estimate{Minor: r.EstimateMinor, Tokens: r.EstimateTokens, Currency: r.Currency})
			if err != nil {
				return err
			}
			reservation = &res
		}
		to := agentrun.Ready
		if profile.StartApproval {
			to = agentrun.Queued
		}
		if !agentrun.CanTransition(r.State, to) {
			return ErrAgentRunState
		}
		if _, err := q.tx.Exec(ctx, `UPDATE agent_runs SET state = $3, fence = fence + 1, lease_hash = NULL, lease_expires_at = NULL, claimed_at = NULL,
			heartbeat_at = NULL, error = NULL, finished_at = NULL, outputs = NULL, budget_breached = false, reservation_id = $4, updated_at = now(),
			version = version + 1 WHERE workspace_id = $1 AND id = $2`, workspace, id, to, reservation); err != nil {
			return err
		}
		if err := cancelPendingApprovals(ctx, q, workspace, id); err != nil {
			return err
		}
		if err := runPushed(ctx, q, workspace, r); err != nil {
			return err
		}
		// Only the agent that wrote a plan has it, and that claim is over: while a stage still needs the plan, it is written again.
		planStage, _ := r.Def.PlanStage()
		needPlan := []string{}
		for _, st := range r.Def.Stages {
			if r.Def.NeedsPlan(st.ID) {
				needPlan = append(needPlan, st.ID)
			}
		}
		if _, err := q.tx.Exec(ctx, `UPDATE agent_run_stages SET state = 'pending', attempts = 0, started_at = NULL, finished_at = NULL
			WHERE workspace_id = $1 AND run_id = $2 AND (state <> 'succeeded' OR stage_id = $3 AND EXISTS (SELECT 1 FROM agent_run_stages n
				WHERE n.workspace_id = $1 AND n.run_id = $2 AND n.stage_id = ANY($4) AND n.state <> 'succeeded'))`, workspace, id, planStage.ID, needPlan); err != nil {
			return err
		}
		if to == agentrun.Queued {
			var key, pipelineName string
			if err := q.tx.QueryRow(ctx, `SELECT p.key || '-' || i.number, pl.name FROM agent_runs r JOIN issues i ON (i.workspace_id, i.id) = (r.workspace_id, r.issue_id)
				JOIN projects p ON (p.workspace_id, p.id) = (i.workspace_id, i.project_id) JOIN pipelines pl ON (pl.workspace_id, pl.id) = (r.workspace_id, r.pipeline_id)
				WHERE r.workspace_id = $1 AND r.id = $2`, workspace, id).Scan(&key, &pipelineName); err != nil {
				return err
			}
			if err := startApproval(ctx, q, workspace, id, r.ProjectID, actor, r.PipelineID, r.PipelineVersion, r.ProfileID, key, pipelineName, profile.DisplayName); err != nil {
				return err
			}
		}
		if err := runChanged(ctx, q, &actor, meta, workspace, id, "agent_run.requeued", map[string]any{"from": r.State, "state": to, "fence": r.Fence + 1}); err != nil {
			return err
		}
		out, err = s.runDetail(ctx, q, workspace, id)
		return err
	})
	return out, err
}

// --- approvals ---

// ListApprovals lists approvals of runs in projects where the actor contributes.
func (s *Service) ListApprovals(ctx context.Context, actor, workspace uuid.UUID, state *string, run *uuid.UUID) ([]api.Approval, error) {
	out := []api.Approval{}
	err := s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		projects, _, err := issueProjects(ctx, q, actor, workspace, current.policy(), nil, true) // readable and contributable
		if err != nil {
			return err
		}
		rows, err := q.tx.Query(ctx, `SELECT `+approvalColumns+` WHERE a.workspace_id = $1 AND a.project_id = ANY($2)
			AND ($3::text IS NULL OR a.state = $3) AND ($4::uuid IS NULL OR a.run_id = $4) ORDER BY a.id DESC LIMIT 200`, workspace, projects, state, run)
		if err != nil {
			return err
		}
		out, err = pgx.CollectRows(rows, scanApproval)
		return err
	})
	return out, err
}

// DecideApproval approves or rejects a pending approval. Only a person who contributes
// to the run's project decides: never the agent, a service identity or an expired request.
// Approving a question needs the person's answer (ADR 0077); nothing else takes one.
func (s *Service) DecideApproval(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta, approve bool, comment, answer *string) (api.Approval, error) {
	var out api.Approval
	if comment != nil && (utf8.RuneCountInString(*comment) > 1000 || strings.ContainsRune(*comment, 0)) {
		return out, IssueFieldError{Field: "comment", Code: "too_long"}
	}
	if answer != nil && !validAnswer(*answer) {
		return out, IssueFieldError{Field: "answer", Code: "invalid"}
	}
	decision := "rejected"
	if approve {
		decision = "approved"
	}
	return s.decideApproval(ctx, actor, workspace, id, meta, decision, comment, answer)
}

// RequestPlanChanges sends a pending plan back to the agent with what should change (ADR
// 0205): its plan stage runs again, and the agent asks for approval of the revised plan.
func (s *Service) RequestPlanChanges(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta, changes string) (api.Approval, error) {
	if !validAnswer(changes) {
		return api.Approval{}, IssueFieldError{Field: "changes", Code: "invalid"}
	}
	return s.decideApproval(ctx, actor, workspace, id, meta, changesRequested, nil, &changes)
}

// changesRequested is the state of a plan a person sent back.
const changesRequested = "changes_requested"

func validAnswer(s string) bool {
	return strings.TrimSpace(s) != "" && utf8.RuneCountInString(s) <= maxAnswer && !strings.ContainsRune(s, 0)
}

func (s *Service) decideApproval(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta, decision string, comment, answer *string) (api.Approval, error) {
	var out api.Approval
	approve, changes := decision == "approved", decision == changesRequested
	err := s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		var run, project uuid.UUID
		var kind, state string
		var expires time.Time
		var revisable bool
		err := q.tx.QueryRow(ctx, `SELECT run_id, project_id, kind, state, expires_at, revisable FROM agent_approvals WHERE workspace_id = $1 AND id = $2`, workspace, id).
			Scan(&run, &project, &kind, &state, &expires, &revisable)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		} else if err != nil {
			return err
		}
		contributes := func(project uuid.UUID) error {
			p, err := getProject(ctx, q, actor, workspace, project, current.policy())
			if err != nil {
				return err
			}
			if !p.Policy.CanMutateIssues() {
				return ErrForbidden
			}
			return nil
		}
		if err := contributes(project); err != nil {
			return err
		}
		var person bool
		if err := q.tx.QueryRow(ctx, `SELECT kind = 'person' FROM users WHERE id = $1`, actor).Scan(&person); err != nil {
			return err
		}
		if !person {
			return ErrForbidden
		}
		r, err := loadRun(ctx, q, workspace, run, true) // the run first, then the approval: the lock order of agent writes
		if err != nil {
			return err
		}
		var created time.Time
		var locked uuid.UUID
		if err := q.tx.QueryRow(ctx, `SELECT project_id, state, expires_at, created_at FROM agent_approvals WHERE workspace_id = $1 AND id = $2 FOR UPDATE`, workspace, id).
			Scan(&locked, &state, &expires, &created); err != nil {
			return err
		}
		// An issue move committed before the locks moves the approval too: the decider
		// must contribute to the project it is in now (V9 OB-1).
		if locked != project {
			if err := contributes(locked); err != nil {
				return err
			}
		}
		if actor == r.AgentUser {
			return ErrForbidden
		}
		if state != "pending" {
			return ErrApprovalDecided
		}
		if !expires.After(time.Now()) {
			return ErrApprovalExpired
		}
		if changes && !revisable {
			return ErrPlanNotRevisable
		}
		if answer != nil && !changes && !(approve && kind == "question") {
			return ErrAnswerNotAllowed
		}
		if answer == nil && approve && kind == "question" {
			return ErrAnswerRequired
		}
		// Only an approval of the run's current queueing (start) or claim (others) moves it.
		claimed := kind == "start" && r.State == agentrun.Queued || kind != "start" && r.ClaimedAt != nil && !created.Before(*r.ClaimedAt)
		if changes && (!claimed || r.State != agentrun.WaitingApproval) {
			return ErrAgentRunState // no agent is there to revise the plan
		}
		if _, err := q.tx.Exec(ctx, `UPDATE agent_approvals SET state = $3, decided_by = $4, decided_at = now(), comment = $5, answer = $6 WHERE workspace_id = $1 AND id = $2`,
			workspace, id, decision, actor, comment, answer); err != nil {
			return err
		}
		switch {
		case !claimed:
		case approve && kind == "start":
			err = moveRun(ctx, q, workspace, r, agentrun.Ready, "")
		case changes:
			// The plan stage goes on, so the agent can ask questions and report the revised plan.
			planStage, _ := r.Def.PlanStage()
			if _, err := q.tx.Exec(ctx, `UPDATE agent_run_stages SET state = 'running', finished_at = NULL WHERE workspace_id = $1 AND run_id = $2 AND stage_id = $3`,
				workspace, run, planStage.ID); err != nil {
				return err
			}
			err = moveRun(ctx, q, workspace, r, agentrun.Running, "")
		case (approve || kind == "permission") && r.State == agentrun.WaitingApproval:
			// Rejecting a permission request denies that one tool call; the stage goes on (ADR 0078).
			err = moveRun(ctx, q, workspace, r, agentrun.Running, "")
		case !approve && agentrun.CanTransition(r.State, agentrun.Failed):
			reason := rejectedText(kind, comment)
			err = moveRun(ctx, q, workspace, r, agentrun.Failed, reason)
		}
		if err != nil {
			return err
		}
		details := map[string]any{"approvalId": id, "kind": kind}
		if answer != nil { // the audit records that an answer or changes were given, not their text
			details["answerLength"] = utf8.RuneCountInString(*answer)
		}
		if err := runChanged(ctx, q, &actor, meta, workspace, run, "approval."+decision, details); err != nil {
			return err
		}
		rows, err := q.tx.Query(ctx, `SELECT `+approvalColumns+` WHERE a.workspace_id = $1 AND a.id = $2`, workspace, id)
		if err != nil {
			return err
		}
		out, err = pgx.CollectExactlyOneRow(rows, scanApproval)
		return err
	})
	return out, err
}

// moveAgentRuns keeps an issue's runs and their approvals in the issue's project after a
// move, since runs are authorized by the project they are stored in. An unfinished run
// whose agent cannot edit issues in the new project is canceled, or asked to stop when an
// agent holds it.
func (m issueMutation) moveAgentRuns(ctx context.Context, issue, project uuid.UUID, meta AuditMeta) error {
	rows, err := m.q.tx.Query(ctx, `UPDATE agent_runs SET project_id = $3, updated_at = now(), version = version + 1
		WHERE workspace_id = $1 AND issue_id = $2 RETURNING id`, m.workspace, issue, project)
	if err != nil {
		return err
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
	if err != nil || len(ids) == 0 {
		return err
	}
	if _, err := m.q.tx.Exec(ctx, `UPDATE agent_approvals SET project_id = $3 WHERE workspace_id = $1 AND run_id = ANY($2)`, m.workspace, ids, project); err != nil {
		return err
	}
	for _, id := range ids {
		r, err := loadRun(ctx, m.q, m.workspace, id, true)
		if err != nil {
			return err
		}
		details := map[string]any{"projectId": project}
		if !agentrun.Terminal(r.State) && r.State != agentrun.CancelRequested {
			ok, err := canEditIssuesAs(ctx, m.q, r.AgentUser, m.workspace, project)
			if err != nil {
				return err
			}
			if !ok {
				to := agentrun.Canceled
				if agentrun.HoldsLease(r.State) {
					to = agentrun.CancelRequested
				}
				if err := moveRun(ctx, m.q, m.workspace, r, to, "The issue moved to a project where the agent cannot edit issues."); err != nil {
					return err
				}
				details["state"] = to
			}
		}
		if err := runChanged(ctx, m.q, &m.actor, meta, m.workspace, id, "agent_run.moved", details); err != nil {
			return err
		}
	}
	return nil
}

// rejectedText says why a run failed when a person rejected what it asked for, with their comment as a quotation.
func rejectedText(kind string, comment *string) string {
	what := map[string]string{"start": "The start of the run", "stage": "A stage", "merge": "The merge", "plan": "The plan", "question": "The agent's question"}[kind]
	if what == "" {
		what = "The agent's request"
	}
	if comment != nil && *comment != "" {
		return what + " was rejected: “" + *comment + "”"
	}
	return what + " was rejected."
}

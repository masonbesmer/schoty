package tenancy

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"

	"schoty/internal/agentrun"
	"schoty/internal/api"
	"schoty/internal/db/sqlcdb"
	"schoty/internal/git"
	"schoty/internal/richtext"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"
)

// The agent protocol (V4-3, ADR 0046). The caller is the service identity of the run's
// agent profile, authenticated by an agent-scoped API token (the HTTP layer refuses
// sessions). Every write presents the fence and lease secret of the current claim.

var (
	ErrStaleLease       = errors.New("agent: the lease is stale")
	ErrRunNotActive     = errors.New("agent: the run is no longer active")
	ErrNotReady         = errors.New("agent: the run is not ready to claim")
	ErrConcurrencyLimit = errors.New("agent: the profile holds as many runs as its concurrency allows")
	ErrEventConflict    = errors.New("agent: another event has this sequence number")
	ErrUsageConflict    = errors.New("agent: other usage has this usage id")
	ErrStageTransition  = errors.New("agent: the stage cannot move to that state")
	ErrStageApproval    = errors.New("agent: the stage needs an approved approval first")
	ErrStagesIncomplete = errors.New("agent: not every stage succeeded")
	ErrStageNotRunning  = errors.New("agent: a question needs its stage running")
	ErrPlanNotReady     = errors.New("agent: the plan stage has not succeeded")
	ErrPlanNotApproved  = errors.New("agent: the run's plan is not approved")
	ErrPlanNotRevisable = errors.New("agent: the agent cannot revise what it asks approval for")
	ErrCIUnavailable    = errors.New("agent: no Git connection can read the pull request's checks")
)

// SeqGapError reports the sequence number the server expects next.
type SeqGapError struct{ Expected int64 }

func (e SeqGapError) Error() string { return "agent: event sequence gap" }

// LeaseProof is what every agent write presents.
type LeaseProof struct {
	Fence  int64
	Secret string
}

// inAgentRun runs fn on a run of the profile whose service identity is actor. Runs of
// other profiles do not exist for the agent.
func (s *Service) inAgentRun(ctx context.Context, actor, workspace, id uuid.UUID, lock bool, fn func(*tenantTx, Workspace, *agentRun) error) error {
	return s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		r, err := loadRun(ctx, q, workspace, id, lock)
		if err != nil {
			return err
		}
		var owner uuid.UUID
		if err := q.tx.QueryRow(ctx, `SELECT service_identity_id FROM agent_profiles WHERE workspace_id = $1 AND id = $2`, workspace, r.ProfileID).Scan(&owner); err != nil {
			return err
		}
		if owner != actor {
			return ErrNotFound
		}
		return fn(q, current, r)
	})
}

// leaseMatches reports whether proof is the fence and secret of the run's latest claim.
func leaseMatches(r *agentRun, proof LeaseProof) bool {
	sum := sha256.Sum256([]byte(proof.Secret))
	return r.LeaseHash != nil && proof.Fence == r.Fence && subtle.ConstantTimeCompare(sum[:], r.LeaseHash) == 1
}

// agentAccessLost rechecks that the agent's identity can still edit issues in the run's
// project. When it cannot, the run is asked to stop (audited) and true is returned.
func agentAccessLost(ctx context.Context, q *tenantTx, actor uuid.UUID, meta AuditMeta, workspace uuid.UUID, r *agentRun) (bool, error) {
	if ok, err := canEditIssuesAs(ctx, q, actor, workspace, r.ProjectID); err != nil || ok {
		return false, err
	}
	if r.State == agentrun.CancelRequested {
		return true, nil
	}
	if err := moveRun(ctx, q, workspace, r, agentrun.CancelRequested, "The agent's identity can no longer edit issues in the project."); err != nil {
		return true, err
	}
	return true, runChanged(ctx, q, &actor, meta, workspace, r.ID, "agent_run.access_lost", nil)
}

// checkLease accepts the current fence with its secret on an unexpired lease of a run that
// still holds one; the secret is compared in constant time.
func checkLease(r *agentRun, proof LeaseProof) error {
	if !leaseMatches(r, proof) {
		return ErrStaleLease
	}
	if !agentrun.HoldsLease(r.State) {
		return ErrRunNotActive
	}
	if r.LeaseExpires == nil || !r.LeaseExpires.After(time.Now()) {
		return ErrStaleLease
	}
	return nil
}

// ClaimAgentRun leases a ready run to its agent within the profile's concurrency. The
// profile row is locked, so concurrent claims of its runs serialize and the count of held
// runs is exact; the run row is locked first, so of concurrent claims of one run exactly
// one finds it ready.
func (s *Service) ClaimAgentRun(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta) (api.AgentLease, error) {
	var out api.AgentLease
	heartbeat, lease := s.leaseTimes()
	err := s.inAgentRun(ctx, actor, workspace, id, true, func(q *tenantTx, _ Workspace, r *agentRun) error {
		if r.State != agentrun.Ready {
			return ErrNotReady
		}
		profile, err := getAgentProfile(ctx, q, workspace, r.ProfileID, true)
		if err != nil {
			return err
		}
		if !profile.Enabled {
			return ErrAgentProfileDisabled
		}
		if ok, err := canEditIssuesAs(ctx, q, actor, workspace, r.ProjectID); err != nil {
			return err
		} else if !ok {
			return ErrForbidden
		}
		var held int32
		if err := q.tx.QueryRow(ctx, `SELECT count(*) FROM agent_runs WHERE workspace_id = $1 AND profile_id = $2
			AND state IN ('leased', 'running', 'waiting_approval', 'cancel_requested')`, workspace, r.ProfileID).Scan(&held); err != nil {
			return err
		}
		if held >= profile.Concurrency {
			return ErrConcurrencyLimit
		}
		raw := make([]byte, 32)
		_, _ = rand.Read(raw)
		secret := base64.RawURLEncoding.EncodeToString(raw)
		hash := sha256.Sum256([]byte(secret))
		if err := q.tx.QueryRow(ctx, `UPDATE agent_runs SET state = 'leased', fence = fence + 1, lease_hash = $3, lease_expires_at = now() + make_interval(secs => $4),
			claimed_at = now(), heartbeat_at = now(), updated_at = now(), version = version + 1 WHERE workspace_id = $1 AND id = $2 RETURNING fence, lease_expires_at`,
			workspace, id, hash[:], lease.Seconds()).Scan(&out.Fence, &out.LeaseExpiresAt); err != nil {
			return err
		}
		out.RunId, out.LeaseSecret, out.NextSeq, out.Currency = id, secret, r.LastSeq+1, r.Currency
		out.HeartbeatIntervalSeconds, out.LeaseSeconds = int32(heartbeat.Seconds()), int32(lease.Seconds())
		if err := runPushed(ctx, q, workspace, r); err != nil {
			return err
		}
		return runChanged(ctx, q, &actor, meta, workspace, id, "agent_run.claimed", map[string]any{"fence": out.Fence})
	})
	return out, err
}

// HeartbeatAgentRun extends the lease and reports the run's state and the latest approval
// requested under the current claim. Heartbeats are not
// audited (one a minute per run); claims, events and completion are. A heartbeat of an
// agent that lost its project access requests cancellation (audited).
func (s *Service) HeartbeatAgentRun(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta, proof LeaseProof) (api.AgentHeartbeat, error) {
	var out api.AgentHeartbeat
	_, lease := s.leaseTimes()
	err := s.inAgentRun(ctx, actor, workspace, id, true, func(q *tenantTx, _ Workspace, r *agentRun) error {
		if err := checkLease(r, proof); err != nil {
			return err
		}
		if _, err := agentAccessLost(ctx, q, actor, meta, workspace, r); err != nil {
			return err
		}
		out.State, out.CancelRequested = api.AgentRunState(r.State), r.State == agentrun.CancelRequested
		var a api.AgentHeartbeatApproval
		err := q.tx.QueryRow(ctx, `SELECT id, kind, state, stage_id, answer FROM agent_approvals WHERE workspace_id = $1 AND run_id = $2 AND created_at >= $3
			ORDER BY id DESC LIMIT 1`, workspace, id, r.ClaimedAt).Scan(&a.Id, &a.Kind, &a.State, &a.StageId, &a.Answer)
		if err == nil {
			out.Approval = &a
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		return q.tx.QueryRow(ctx, `UPDATE agent_runs SET lease_expires_at = now() + make_interval(secs => $3), heartbeat_at = now()
			WHERE workspace_id = $1 AND id = $2 RETURNING lease_expires_at`, workspace, id, lease.Seconds()).Scan(&out.LeaseExpiresAt)
	})
	return out, err
}

// cleanURL drops the query string and fragment, where links carry tokens.
func cleanURL(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return raw
	}
	u.RawQuery, u.ForceQuery, u.Fragment, u.RawFragment = "", false, "", ""
	return u.String()
}

// redactJSON returns v with every string value redacted, or false when a key or string
// holds a NUL character (refused: PostgreSQL jsonb cannot store it).
func redactJSON(v any) (any, bool) {
	switch t := v.(type) {
	case string:
		return agentrun.Redact(t), !strings.ContainsRune(t, 0)
	case map[string]any:
		out := make(map[string]any, len(t))
		for k, e := range t {
			r, ok := redactJSON(e)
			if !ok || strings.ContainsRune(k, 0) {
				return nil, false
			}
			out[k] = r
		}
		return out, true
	case []any:
		out := make([]any, len(t))
		for i, e := range t {
			r, ok := redactJSON(e)
			if !ok {
				return nil, false
			}
			out[i] = r
		}
		return out, true
	}
	return v, true
}

// typedOutputs checks completion outputs against the output types the run's pipeline
// snapshot declares (and pullRequest, the reference adapter's pull request link): url and
// pull_request values must be https URLs, stored without query or fragment; string values
// are redacted and bounded; undeclared values are redacted JSON. It reports false for a
// value of the wrong shape or a NUL character.
func typedOutputs(def agentrun.Definition, in map[string]any) (map[string]any, bool) {
	types := map[string]string{"pullRequest": "pull_request"}
	for _, st := range def.Stages {
		for _, o := range st.Outputs {
			if types[o.Name] != "url" && types[o.Name] != "pull_request" {
				types[o.Name] = o.Type // a link type wins over string when stages disagree
			}
		}
	}
	out := make(map[string]any, len(in))
	for k, v := range in {
		str, isString := v.(string)
		if strings.ContainsRune(k, 0) {
			return nil, false
		}
		switch types[k] {
		case "url", "pull_request":
			if !isString || !httpsURL(str) {
				return nil, false
			}
			out[k] = cleanURL(str)
		case "string":
			if !isString || strings.ContainsRune(str, 0) {
				return nil, false
			}
			out[k] = truncate(agentrun.Redact(str), 2000)
		default:
			r, ok := redactJSON(v)
			if !ok {
				return nil, false
			}
			out[k] = r
		}
	}
	return out, true
}

func amount(n int64) bool { return n >= 0 && n <= MaxAgentAmount }

func httpsURL(raw string) bool {
	u, err := url.Parse(raw)
	return err == nil && u.Scheme == "https" && u.Host != "" && u.User == nil && len(raw) <= 2000
}

// ReportAgentRunEvent appends the next event: seq is exactly last+1, an identical replay
// of a stored seq is a no-op, a different payload under a stored seq is a conflict.
func (s *Service) ReportAgentRunEvent(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta, in api.AgentEventInput) (api.AgentRunEvent, error) {
	var out api.AgentRunEvent
	payload, _ := json.Marshal(struct {
		StageID     *string                        `json:"stageId"`
		StageState  *api.AgentEventInputStageState `json:"stageState"`
		Message     *string                        `json:"message"`
		Artifacts   *[]api.AgentArtifact           `json:"artifacts"`
		PullRequest *api.AgentPullRequest          `json:"pullRequest"`
	}{in.StageId, in.StageState, in.Message, in.Artifacts, in.PullRequest})
	hash := sha256.Sum256(payload)
	message := deref(in.Message)
	switch {
	case in.Seq < 1:
		return out, IssueFieldError{Field: "seq", Code: "out_of_range"}
	case utf8.RuneCountInString(message) > 2000 || strings.ContainsRune(message, 0):
		return out, IssueFieldError{Field: "message", Code: "too_long"}
	case in.Artifacts != nil && len(*in.Artifacts) > 20:
		return out, IssueFieldError{Field: "artifacts", Code: "too_many"}
	case in.PullRequest != nil && (!httpsURL(in.PullRequest.Url) || in.PullRequest.Number < 1):
		return out, IssueFieldError{Field: "pullRequest", Code: "invalid"}
	case in.StageId == nil && in.StageState != nil:
		return out, IssueFieldError{Field: "stageId", Code: "required", Message: "Name the stage that stageState is about."}
	}
	artifacts := derefSlice(in.Artifacts)
	for _, a := range artifacts {
		if !httpsURL(a.Url) || !agentrun.ValidCapability(a.Kind) || utf8.RuneCountInString(deref(a.Label)) > 200 || strings.ContainsRune(deref(a.Label), 0) {
			return out, IssueFieldError{Field: "artifacts", Code: "invalid"}
		}
	}
	for i := range artifacts {
		artifacts[i].Url = cleanURL(artifacts[i].Url)
		if artifacts[i].Label != nil {
			label := truncate(agentrun.Redact(*artifacts[i].Label), 200)
			artifacts[i].Label = &label
		}
	}
	var pullRequest *api.AgentPullRequest
	if in.PullRequest != nil {
		pullRequest = &api.AgentPullRequest{Number: in.PullRequest.Number, Url: cleanURL(in.PullRequest.Url)}
	}
	var forbidden bool
	err := s.inAgentRun(ctx, actor, workspace, id, true, func(q *tenantTx, _ Workspace, r *agentRun) error {
		// A replay of a stored event under the latest claim is a no-op even after the run ended.
		if in.Seq <= r.LastSeq && leaseMatches(r, LeaseProof{in.Fence, in.LeaseSecret}) {
			var stored []byte
			if err := q.tx.QueryRow(ctx, `SELECT payload_hash FROM agent_run_events WHERE workspace_id = $1 AND run_id = $2 AND seq = $3`, workspace, id, in.Seq).Scan(&stored); err != nil {
				return err
			}
			if subtle.ConstantTimeCompare(stored, hash[:]) != 1 {
				return ErrEventConflict
			}
			rows, err := q.tx.Query(ctx, `SELECT seq, stage_id, stage_state, message, artifacts, pull_request, created_at FROM agent_run_events
				WHERE workspace_id = $1 AND run_id = $2 AND seq = $3`, workspace, id, in.Seq)
			if err != nil {
				return err
			}
			out, err = pgx.CollectExactlyOneRow(rows, scanRunEvent)
			return err
		}
		if err := checkLease(r, LeaseProof{in.Fence, in.LeaseSecret}); err != nil {
			return err
		}
		if in.Seq != r.LastSeq+1 {
			return SeqGapError{Expected: r.LastSeq + 1}
		}
		if lost, err := agentAccessLost(ctx, q, actor, meta, workspace, r); err != nil || lost {
			forbidden = lost
			return err
		}
		if in.StageId != nil && in.StageState == nil {
			if _, ok := r.Def.Stage(*in.StageId); !ok {
				return unknownStage(*in.StageId)
			}
		} else if in.StageId != nil {
			if err := moveStage(ctx, q, workspace, r, *in.StageId, string(*in.StageState)); err != nil {
				return err
			}
		}
		if r.State == agentrun.Leased {
			if err := moveRun(ctx, q, workspace, r, agentrun.Running, ""); err != nil {
				return err
			}
		}
		redacted := truncate(agentrun.Redact(message), 2000)
		rawArtifacts, _ := json.Marshal(artifacts)
		var pr []byte
		if pullRequest != nil {
			pr, _ = json.Marshal(pullRequest)
			if _, err := q.tx.Exec(ctx, `UPDATE agent_runs SET pull_request_url = $3, pull_request_number = $4, updated_at = now() WHERE workspace_id = $1 AND id = $2`,
				workspace, id, pullRequest.Url, pullRequest.Number); err != nil {
				return err
			}
		}
		rows, err := q.tx.Query(ctx, `INSERT INTO agent_run_events (workspace_id, run_id, seq, fence, stage_id, stage_state, message, artifacts, pull_request, payload_hash)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING seq, stage_id, stage_state, message, artifacts, pull_request, created_at`,
			workspace, id, in.Seq, r.Fence, in.StageId, in.StageState, redacted, rawArtifacts, pr, hash[:])
		if err != nil {
			return err
		}
		if out, err = pgx.CollectExactlyOneRow(rows, scanRunEvent); err != nil {
			return err
		}
		if _, err := q.tx.Exec(ctx, `UPDATE agent_runs SET last_seq = $3 WHERE workspace_id = $1 AND id = $2`, workspace, id, in.Seq); err != nil {
			return err
		}
		return runChanged(ctx, q, &actor, meta, workspace, id, "agent_run.event", map[string]any{"seq": in.Seq, "stageId": in.StageId, "stageState": in.StageState,
			"pullRequest": in.PullRequest != nil})
	})
	if err == nil && forbidden {
		err = ErrForbidden
	}
	return out, err
}

func unknownStage(id string) error {
	return IssueFieldError{Field: "stageId", Code: "not_found", Message: "The run's pipeline has no stage " + id + "."}
}

// moveStage validates and applies a stage transition: a stage starts only after its needs
// succeeded and, when gated, after a stage approval requested under the current lease was
// approved; a failed stage starts again only within its retries.
func moveStage(ctx context.Context, q *tenantTx, workspace uuid.UUID, r *agentRun, stageID, to string) error {
	stage, ok := r.Def.Stage(stageID)
	if !ok {
		return unknownStage(stageID)
	}
	var from string
	var attempts int
	if err := q.tx.QueryRow(ctx, `SELECT state, attempts FROM agent_run_stages WHERE workspace_id = $1 AND run_id = $2 AND stage_id = $3 FOR UPDATE`,
		workspace, r.ID, stageID).Scan(&from, &attempts); err != nil {
		return err
	}
	if !agentrun.StageTransition(from, to, attempts, stage.Retries) {
		return ErrStageTransition
	}
	if to != agentrun.StageRunning {
		_, err := q.tx.Exec(ctx, `UPDATE agent_run_stages SET state = $4, finished_at = now() WHERE workspace_id = $1 AND run_id = $2 AND stage_id = $3`, workspace, r.ID, stageID, to)
		return err
	}
	var done int
	if err := q.tx.QueryRow(ctx, `SELECT count(*) FROM agent_run_stages WHERE workspace_id = $1 AND run_id = $2 AND stage_id = ANY($3) AND state = 'succeeded'`,
		workspace, r.ID, stage.Needs).Scan(&done); err != nil {
		return err
	}
	if done != len(stage.Needs) {
		return ErrStageTransition
	}
	if stage.Approval {
		kind := "stage"
		if r.Def.NeedsPlan(stageID) {
			kind = "plan"
		}
		var approved bool
		if err := q.tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM agent_approvals WHERE workspace_id = $1 AND run_id = $2 AND kind = $5 AND stage_id = $3
			AND state = 'approved' AND created_at >= $4)`, workspace, r.ID, stageID, r.ClaimedAt, kind).Scan(&approved); err != nil {
			return err
		}
		if !approved {
			return ErrStageApproval
		}
	}
	_, err := q.tx.Exec(ctx, `UPDATE agent_run_stages SET state = 'running', attempts = attempts + 1, started_at = now(), finished_at = NULL
		WHERE workspace_id = $1 AND run_id = $2 AND stage_id = $3`, workspace, r.ID, stageID)
	return err
}

// ReportAgentRunUsage records usage once per usage id against the run's reservation, grows
// the reservation to cover it, and on a budget breach requests cancellation, audits and
// notifies the requester.
func (s *Service) ReportAgentRunUsage(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta, in api.AgentUsageInput) (api.AgentUsageResult, error) {
	var out api.AgentUsageResult
	switch {
	case in.UsageId == "" || utf8.RuneCountInString(in.UsageId) > 200 || strings.ContainsRune(in.UsageId, 0):
		return out, IssueFieldError{Field: "usageId", Code: "invalid"}
	case !amount(in.InputTokens) || !amount(in.OutputTokens) || in.CostMinor != nil && !amount(*in.CostMinor):
		return out, IssueFieldError{Field: "inputTokens", Code: "out_of_range"}
	case in.CostMinor != nil && in.Currency == nil:
		return out, IssueFieldError{Field: "currency", Code: "required"}
	}
	err := s.inAgentRun(ctx, actor, workspace, id, true, func(q *tenantTx, _ Workspace, r *agentRun) error {
		if err := checkLease(r, LeaseProof{in.Fence, in.LeaseSecret}); err != nil {
			return err
		}
		if in.CostMinor != nil && *in.Currency != r.Currency {
			return IssueFieldError{Field: "currency", Code: "mismatch"}
		}
		var input, output int64
		var cost *int64
		err := q.tx.QueryRow(ctx, `SELECT input_tokens, output_tokens, cost_minor FROM agent_run_usage WHERE workspace_id = $1 AND run_id = $2 AND usage_id = $3`,
			workspace, id, in.UsageId).Scan(&input, &output, &cost)
		if err == nil {
			if input != in.InputTokens || output != in.OutputTokens || (cost == nil) != (in.CostMinor == nil) || cost != nil && *cost != *in.CostMinor {
				return ErrUsageConflict
			}
			out.CancelRequested, out.BudgetBreached = r.State == agentrun.CancelRequested, r.Breached
			return q.tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM agent_run_usage WHERE workspace_id = $1 AND run_id = $2 AND cost_minor IS NULL)`,
				workspace, id).Scan(&out.CostUnknown)
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if r.Reservation == nil {
			return ErrRunNotActive
		}
		var currency *string
		if in.CostMinor != nil {
			currency = in.Currency
		}
		if _, err := q.tx.Exec(ctx, `INSERT INTO agent_run_usage (workspace_id, run_id, usage_id, reservation_id, input_tokens, output_tokens, cost_minor, currency)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, workspace, id, in.UsageId, *r.Reservation, in.InputTokens, in.OutputTokens, in.CostMinor, currency); err != nil {
			return err
		}
		var tokens int64
		var minor *int64
		if err := q.tx.QueryRow(ctx, `SELECT LEAST(coalesce(sum(input_tokens + output_tokens), 0), 4611686018427387903)::bigint, CASE WHEN sum(cost_minor) IS NOT NULL THEN LEAST(sum(cost_minor), 4611686018427387903) END::bigint
			FROM agent_run_usage WHERE workspace_id = $1 AND run_id = $2 AND reservation_id = $3`, workspace, id, *r.Reservation).Scan(&tokens, &minor); err != nil {
			return err
		}
		over, err := growReservation(ctx, q.tx, workspace, *r.Reservation, minor, tokens)
		if err != nil {
			return err
		}
		if err := runChanged(ctx, q, &actor, meta, workspace, id, "agent_run.usage", map[string]any{"usageId": in.UsageId, "inputTokens": in.InputTokens,
			"outputTokens": in.OutputTokens, "costMinor": in.CostMinor}); err != nil {
			return err
		}
		if len(over) > 0 && !r.Breached {
			if err := s.breach(ctx, q, workspace, r, over, meta); err != nil {
				return err
			}
		}
		out.CancelRequested, out.BudgetBreached = r.State == agentrun.CancelRequested, r.Breached
		return q.tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM agent_run_usage WHERE workspace_id = $1 AND run_id = $2 AND cost_minor IS NULL)`,
			workspace, id).Scan(&out.CostUnknown)
	})
	return out, err
}

// breach records that the run's usage passed budget limits: the budgets are marked and
// audited, the run is asked to stop (an external agent may ignore it), and the requester
// is notified.
func (s *Service) breach(ctx context.Context, q *tenantTx, workspace uuid.UUID, r *agentRun, over []api.Budget, meta AuditMeta) error {
	for _, b := range over {
		if _, err := q.tx.Exec(ctx, `UPDATE ai_budgets SET breached_at = now() WHERE workspace_id = $1 AND id = $2`, workspace, b.Id); err != nil {
			return err
		}
		details, _ := json.Marshal(map[string]any{"run": r.ID, "spent_minor": b.SpentMinor, "limit_minor": b.LimitMinor,
			"spent_tokens": b.SpentTokens, "limit_tokens": b.LimitTokens, "currency": b.Currency})
		target, resource := b.Id.String(), "budget"
		if err := q.InsertAudit(ctx, sqlcdb.InsertAuditParams{WorkspaceID: &workspace, Action: "budget.breached", TargetType: &resource, TargetID: &target, Details: details}); err != nil {
			return err
		}
	}
	if _, err := q.tx.Exec(ctx, `UPDATE agent_runs SET budget_breached = true WHERE workspace_id = $1 AND id = $2`, workspace, r.ID); err != nil {
		return err
	}
	r.Breached = true
	if r.State != agentrun.CancelRequested {
		if err := moveRun(ctx, q, workspace, r, agentrun.CancelRequested, "A budget was exceeded."); err != nil {
			return err
		}
	}
	if err := runChanged(ctx, q, nil, meta, workspace, r.ID, "agent_run.budget_breached", map[string]any{"budgets": len(over)}); err != nil {
		return err
	}
	return notifyRun(ctx, q, workspace, r, "agent", "An agent run exceeded a budget; cancellation was requested.", nil, r.RequestedBy)
}

// RequestAgentApproval stores an immutable approval request and makes the run wait.
func (s *Service) RequestAgentApproval(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta, in api.AgentApprovalRequest) (api.Approval, error) {
	var out api.Approval
	summary := strings.TrimSpace(in.Summary)
	payload := map[string]any{}
	if in.Payload != nil {
		payload = *in.Payload
	}
	raw, _ := json.Marshal(payload)
	redacted, clean := redactJSON(payload)
	question := in.Kind == api.AgentApprovalRequestKindQuestion
	plan := in.Kind == api.AgentApprovalRequestKindPlan
	permission := in.Kind == api.AgentApprovalRequestKindPermission
	needsStage := question || plan || permission || in.Kind == api.AgentApprovalRequestKindStage
	switch {
	case !clean:
		return out, IssueFieldError{Field: "payload", Code: "invalid"}
	case summary == "" || utf8.RuneCountInString(summary) > 1000 || strings.ContainsRune(summary, 0):
		return out, IssueFieldError{Field: "summary", Code: "invalid"}
	case len(raw) > maxAgentJSON:
		return out, IssueFieldError{Field: "payload", Code: "too_large"}
	case !in.Kind.Valid():
		return out, IssueFieldError{Field: "kind", Code: "invalid"}
	case needsStage != (in.StageId != nil):
		return out, IssueFieldError{Field: "stageId", Code: "invalid"}
	case question && !(validQuestion(payload["question"]) && agentrun.OnlyKeys(payload, "question")):
		return out, IssueFieldError{Field: "payload.question", Code: "invalid"}
	case deref(in.Revisable) && !plan:
		return out, IssueFieldError{Field: "revisable", Code: "invalid"}
	case permission && !validPermission(payload):
		return out, IssueFieldError{Field: "payload", Code: "invalid"}
	}
	if plan {
		if _, err := agentrun.ParsePlan(payload); err != nil {
			return out, IssueFieldError{Field: "payload", Code: "invalid_plan"}
		}
	}
	err := s.inAgentRun(ctx, actor, workspace, id, true, func(q *tenantTx, _ Workspace, r *agentRun) error {
		if err := checkLease(r, LeaseProof{in.Fence, in.LeaseSecret}); err != nil {
			return err
		}
		if in.StageId != nil {
			if _, ok := r.Def.Stage(*in.StageId); !ok {
				return IssueFieldError{Field: "stageId", Code: "not_found", Message: "The run's pipeline has no stage " + *in.StageId + "."}
			}
		}
		if !agentrun.CanTransition(r.State, agentrun.WaitingApproval) {
			return ErrAgentRunState
		}
		if in.StageId != nil {
			// A gated stage that needs the plan stage is approved through its plan; others
			// through a stage approval (ADR 0078).
			needsPlan := r.Def.NeedsPlan(*in.StageId)
			st, _ := r.Def.Stage(*in.StageId)
			switch {
			case plan && (!needsPlan || !st.Approval), in.Kind == api.AgentApprovalRequestKindStage && needsPlan:
				return IssueFieldError{Field: "kind", Code: "invalid"}
			case plan:
				planStage, _ := r.Def.PlanStage()
				var done bool
				if err := q.tx.QueryRow(ctx, `SELECT state = 'succeeded' FROM agent_run_stages WHERE workspace_id = $1 AND run_id = $2 AND stage_id = $3`,
					workspace, id, planStage.ID).Scan(&done); err != nil {
					return err
				}
				if !done {
					return ErrPlanNotReady
				}
			}
		}
		if question || permission {
			var running bool
			if err := q.tx.QueryRow(ctx, `SELECT state = 'running' FROM agent_run_stages WHERE workspace_id = $1 AND run_id = $2 AND stage_id = $3`,
				workspace, id, *in.StageId).Scan(&running); err != nil {
				return err
			}
			if !running {
				return ErrStageNotRunning
			}
		}
		approval, err := insertApproval(ctx, q, workspace, id, r.ProjectID, in.StageId, string(in.Kind), agentrun.Redact(summary), redacted.(map[string]any), deref(in.Revisable), actor)
		if err != nil {
			return err
		}
		if err := moveRun(ctx, q, workspace, r, agentrun.WaitingApproval, ""); err != nil {
			return err
		}
		if err := runChanged(ctx, q, &actor, meta, workspace, id, "approval.requested", map[string]any{"approvalId": approval, "kind": in.Kind, "stageId": in.StageId}); err != nil {
			return err
		}
		title := "An agent asks for approval: "
		switch {
		case question:
			title = "An agent asks a question: "
		case plan:
			title = "An agent asks you to approve its plan: "
		case permission:
			title = "An agent asks to use a tool outside its plan: "
		}
		if err := notifyRun(ctx, q, workspace, r, "approval", title+agentrun.Redact(summary), nil, r.RequestedBy); err != nil {
			return err
		}
		rows, err := q.tx.Query(ctx, `SELECT `+approvalColumns+` WHERE a.workspace_id = $1 AND a.id = $2`, workspace, approval)
		if err != nil {
			return err
		}
		out, err = pgx.CollectExactlyOneRow(rows, scanApproval)
		return err
	})
	return out, err
}

// CompleteAgentRun ends the run with the agent's outcome.
func (s *Service) CompleteAgentRun(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta, in api.AgentCompletion) (api.AgentRun, error) {
	var out api.AgentRun
	if in.Outputs != nil {
		if raw, _ := json.Marshal(*in.Outputs); len(raw) > maxAgentJSON {
			return out, IssueFieldError{Field: "outputs", Code: "too_large"}
		}
	}
	message := deref(in.Error)
	reason := truncate(agentrun.Redact(message), 2000)
	var forbidden bool
	switch {
	case utf8.RuneCountInString(message) > 2000 || strings.ContainsRune(message, 0):
		return out, IssueFieldError{Field: "error", Code: "too_long"}
	case in.Outcome != api.AgentCompletionOutcomeSucceeded && in.Outcome != api.AgentCompletionOutcomeFailed && in.Outcome != api.AgentCompletionOutcomeCanceled:
		return out, IssueFieldError{Field: "outcome", Code: "invalid"}
	}
	err := s.inAgentRun(ctx, actor, workspace, id, true, func(q *tenantTx, _ Workspace, r *agentRun) error {
		var outputs []byte
		if in.Outputs != nil {
			typed, ok := typedOutputs(r.Def, *in.Outputs)
			if !ok {
				return IssueFieldError{Field: "outputs", Code: "invalid"}
			}
			outputs, _ = json.Marshal(typed)
		}
		proof := LeaseProof{in.Fence, in.LeaseSecret}
		// An identical completion replayed under the latest claim returns the ended run.
		if agentrun.Terminal(r.State) && r.State == string(in.Outcome) && leaseMatches(r, proof) {
			var same bool
			if err := q.tx.QueryRow(ctx, `SELECT outputs IS NOT DISTINCT FROM $3::jsonb AND ($4 = '' OR error = $4) FROM agent_runs WHERE workspace_id = $1 AND id = $2`,
				workspace, id, outputs, reason).Scan(&same); err != nil {
				return err
			}
			if same {
				var err error
				out, err = s.runDetail(ctx, q, workspace, id)
				return err
			}
		}
		if err := checkLease(r, proof); err != nil {
			return err
		}
		if lost, err := agentAccessLost(ctx, q, actor, meta, workspace, r); err != nil {
			return err
		} else if lost && in.Outcome == api.AgentCompletionOutcomeSucceeded {
			forbidden = true
			return nil
		}
		if in.Outcome == api.AgentCompletionOutcomeSucceeded {
			var open int
			if err := q.tx.QueryRow(ctx, `SELECT count(*) FROM agent_run_stages WHERE workspace_id = $1 AND run_id = $2 AND state <> 'succeeded'`, workspace, id).Scan(&open); err != nil {
				return err
			}
			if open > 0 {
				return ErrStagesIncomplete
			}
		}
		if _, err := q.tx.Exec(ctx, `UPDATE agent_runs SET outputs = $3 WHERE workspace_id = $1 AND id = $2`, workspace, id, outputs); err != nil {
			return err
		}
		if err := moveRun(ctx, q, workspace, r, string(in.Outcome), reason); err != nil {
			return err
		}
		if err := runChanged(ctx, q, &actor, meta, workspace, id, "agent_run.completed", map[string]any{"outcome": in.Outcome}); err != nil {
			return err
		}
		if in.Outcome == api.AgentCompletionOutcomeFailed {
			if err := notifyRun(ctx, q, workspace, r, "agent", "An agent run failed.", nil, r.RequestedBy); err != nil {
				return err
			}
		}
		var err error
		out, err = s.runDetail(ctx, q, workspace, id)
		return err
	})
	if err == nil && forbidden {
		err = ErrForbidden
	}
	return out, err
}

// AgentRunPipeline is what the agent needs to execute the run: the snapshot, stage and
// approval states, its repositories in the project, and the issue fields as the agent's
// identity reads them (untrusted text).
func (s *Service) AgentRunPipeline(ctx context.Context, actor, workspace, id uuid.UUID) (api.AgentRunPipeline, error) {
	var out api.AgentRunPipeline
	err := s.inAgentRun(ctx, actor, workspace, id, false, func(q *tenantTx, current Workspace, r *agentRun) error {
		m := issueMutation{q: q, actor: actor, workspace: workspace, policy: current.policy()}
		row, err := q.GetIssue(ctx, sqlcdb.GetIssueParams{WorkspaceID: workspace, ID: r.IssueID})
		if err != nil {
			return missingIssue(err)
		}
		p, err := getProject(ctx, q, actor, workspace, row.ProjectID, current.policy())
		if err != nil || row.DeletedAt != nil {
			return ErrForbidden // the agent's identity can no longer read the issue
		}
		doc, err := m.readDocument(ctx, row, row.Description)
		if err != nil {
			return err
		}
		out.Issue = api.AgentIssueInput{Id: row.ID, Key: fmt.Sprintf("%s-%d", p.Key, row.Number), Title: row.Title, Description: richtext.Markdown(doc), Untrusted: true}
		if out.Stages, err = runStages(ctx, q, workspace, r); err != nil {
			return err
		}
		if out.Approvals, err = runApprovals(ctx, q, workspace, id); err != nil {
			return err
		}
		// Columns in api.AgentRepository field order (RowToStructByPos).
		rows, err := q.tx.Query(ctx, `SELECT g.full_name, g.html_url, g.id FROM agent_profiles ap
			JOIN project_repositories pr ON pr.workspace_id = ap.workspace_id AND pr.project_id = $3 AND pr.repository_id = ANY(ap.repository_ids)
			JOIN git_repositories g ON (g.workspace_id, g.id) = (pr.workspace_id, pr.repository_id)
			WHERE ap.workspace_id = $1 AND ap.id = $2 ORDER BY g.full_name`, workspace, r.ProfileID, r.ProjectID)
		if err != nil {
			return err
		}
		if out.Repositories, err = pgx.CollectRows(rows, pgx.RowToStructByPos[api.AgentRepository]); err != nil {
			return err
		}
		if out.FollowUp, err = followUpInput(ctx, q, workspace, id); err != nil {
			return err
		}
		def, _ := json.Marshal(r.Def)
		if err := json.Unmarshal(def, &out.Definition); err != nil {
			return err
		}
		if err := q.tx.QueryRow(ctx, `SELECT ap.merge_policy, r.follow_ci FROM agent_runs r JOIN agent_profiles ap ON (ap.workspace_id, ap.id) = (r.workspace_id, r.profile_id)
			WHERE r.workspace_id = $1 AND r.id = $2`, workspace, id).Scan(&out.MergePolicy, &out.FollowCi); err != nil {
			return err
		}
		out.RunId, out.State, out.PipelineVersion, out.Currency = id, api.AgentRunState(r.State), r.PipelineVersion, r.Currency
		return nil
	})
	return out, err
}

// followUpInput is the pull request a run goes on with (a follow-up's, or a requeued run's
// own), what the person asked for and the checks last seen failing on it (ADR 0199); nil
// for a run without one. Until a follow-up of a merged pull request opened its own, that is
// the merged one (ADR 0207).
func followUpInput(ctx context.Context, q *tenantTx, workspace, run uuid.UUID) (*api.AgentFollowUpInput, error) {
	out := &api.AgentFollowUpInput{}
	err := q.tx.QueryRow(ctx, `SELECT p.pull_request_url, p.pull_request_number, r.instructions, r.follow_up_of IS NULL, p.id <> r.id
		FROM agent_runs r JOIN agent_runs p ON p.workspace_id = r.workspace_id AND p.id = CASE WHEN r.pull_request_url IS NULL THEN r.follow_up_of ELSE r.id END
		WHERE r.workspace_id = $1 AND r.id = $2 AND p.pull_request_url IS NOT NULL AND p.pull_request_number IS NOT NULL`, workspace, run).
		Scan(&out.PullRequest.Url, &out.PullRequest.Number, &out.Instructions, &out.Requeued, &out.Merged)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	} else if err != nil {
		return nil, err
	}
	rows, err := q.tx.Query(ctx, `SELECT DISTINCT ON (c.name) c.name, c.status, c.url, c.updated_at FROM agent_runs r
		JOIN git_links l ON l.workspace_id = r.workspace_id AND l.issue_id = r.issue_id AND l.kind = 'pull_request' AND l.url = r.pull_request_url
		JOIN git_checks c ON c.workspace_id = l.workspace_id AND c.repository_id = l.repository_id AND c.head_sha = l.head_sha
		WHERE r.workspace_id = $1 AND r.id = $2 AND c.status = 'failure' ORDER BY c.name LIMIT 50`, workspace, run)
	if err != nil {
		return nil, err
	}
	out.FailedChecks, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (api.GitCheck, error) {
		var c api.GitCheck
		return c, row.Scan(&c.Name, &c.Status, &c.Url, &c.UpdatedAt)
	})
	if out.FailedChecks == nil {
		out.FailedChecks = []api.GitCheck{}
	}
	return out, err
}

// CheckAgentRunCI reads the state and checks of the run's pull request from the Git host for
// an agent that follows CI (ADR 0199), and stores them on the issue's link as a refresh by
// a person does. Only a repository that the profile may use in the project is read.
func (s *Service) CheckAgentRunCI(ctx context.Context, actor, workspace, id uuid.UUID, proof LeaseProof) (api.AgentRunCI, error) {
	out := api.AgentRunCI{Checks: []api.GitCheck{}}
	var conn gitConnection
	var repository uuid.UUID
	var providerID, number int64
	var address string
	err := s.inAgentRun(ctx, actor, workspace, id, false, func(q *tenantTx, _ Workspace, r *agentRun) error {
		if err := checkLease(r, proof); err != nil {
			return err
		}
		if ok, err := canEditIssuesAs(ctx, q, actor, workspace, r.ProjectID); err != nil {
			return err
		} else if !ok {
			return ErrForbidden
		}
		var url *string
		var n *int64
		if err := q.tx.QueryRow(ctx, `SELECT pull_request_url, pull_request_number FROM agent_runs WHERE workspace_id = $1 AND id = $2`, workspace, id).Scan(&url, &n); err != nil {
			return err
		}
		if url == nil || n == nil {
			return ErrNoPullRequest
		}
		address, number = *url, *n
		err := q.tx.QueryRow(ctx, `SELECT g.id FROM agent_profiles ap
			JOIN project_repositories pr ON pr.workspace_id = ap.workspace_id AND pr.project_id = $3 AND pr.repository_id = ANY(ap.repository_ids)
			JOIN git_repositories g ON (g.workspace_id, g.id) = (pr.workspace_id, pr.repository_id)
			WHERE ap.workspace_id = $1 AND ap.id = $2 AND starts_with(lower($4), lower(g.html_url) || '/') ORDER BY g.id LIMIT 1`,
			workspace, r.ProfileID, r.ProjectID, address).Scan(&repository)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrCIUnavailable
		} else if err != nil {
			return err
		}
		conn, providerID, err = connectionForRepository(ctx, q, workspace, repository, r.ProjectID)
		return err
	})
	if err != nil {
		return out, err
	}
	if s.git == nil {
		return out, ErrCIUnavailable
	}
	if !s.git.refresh.Allow("agent-run-ci:" + id.String()) {
		return out, ErrGitRefreshBusy
	}
	unavailable := func(err error) error {
		slog.Warn("agent run CI", "workspace", workspace, "run", id, "err", err)
		return ErrCIUnavailable
	}
	if conn.Paused {
		return out, ErrCIUnavailable
	}
	gc, err := s.git.client(conn)
	if err != nil {
		return out, unavailable(err)
	}
	l, err := gc.PullRequest(ctx, providerID, number)
	if err != nil {
		return out, unavailable(err)
	}
	if !conn.remoteURL(l.URL) || !strings.EqualFold(cleanURL(l.URL), address) {
		return out, ErrCIUnavailable
	}
	if l.Checks, err = gc.Checks(ctx, providerID, l.HeadSHA); err != nil {
		return out, unavailable(err)
	}
	l.CIStatus = git.CombineChecks(l.Checks)
	err = s.inAgentRun(ctx, actor, workspace, id, false, func(q *tenantTx, _ Workspace, r *agentRun) error {
		if err := checkLease(r, proof); err != nil {
			return err
		}
		if _, _, err := connectionForRepository(ctx, q, workspace, repository, r.ProjectID); err != nil {
			return err // unmapped, or the issue moved, meanwhile
		}
		if _, err := upsertLink(ctx, q, workspace, r.IssueID, repository, l, "key", nil); err != nil {
			return err
		}
		if _, err := storeChecks(ctx, q, workspace, repository, l.HeadSHA, l.Checks, true); err != nil {
			return err
		}
		return linksChanged(ctx, q, workspace, r.IssueID)
	})
	if errors.Is(err, ErrGitUnmapped) {
		return out, ErrCIUnavailable
	}
	out.State, out.HeadSha = api.AgentRunCIState(l.State), l.HeadSHA
	for _, c := range l.Checks {
		if status := api.GitCheckStatus(git.CombineCI(c.Status)); c.Name != "" && status != "" {
			out.Checks = append(out.Checks, api.GitCheck{Name: c.Name, Status: status, Url: safeCheckURL(c.URL), UpdatedAt: c.UpdatedAt})
		}
	}
	return out, err
}

// --- lease and approval expiry ---

// ReapAgentRuns marks runs whose lease expired unknown (never re-dispatching them) and
// approvals past their expiry expired; a run waiting on an expired approval fails.
func (s *Service) ReapAgentRuns(ctx context.Context) error {
	type due struct{ workspace, id uuid.UUID }
	list := func(query string) ([]due, error) {
		rows, err := s.pool.Query(ctx, query)
		if err != nil {
			return nil, err
		}
		return pgx.CollectRows(rows, func(r pgx.CollectableRow) (due, error) {
			var d due
			return d, r.Scan(&d.workspace, &d.id)
		})
	}
	meta := AuditMeta{RequestID: "agent-reaper"}
	leases, err := list(`SELECT workspace_id, id FROM expired_agent_leases(100)`)
	if err != nil {
		return err
	}
	var errs []error
	for _, d := range leases {
		errs = append(errs, s.inWorkspaceTx(ctx, d.workspace, func(q *tenantTx) error {
			r, err := loadRun(ctx, q, d.workspace, d.id, true)
			if err != nil || !agentrun.HoldsLease(r.State) || r.LeaseExpires == nil || r.LeaseExpires.After(time.Now()) {
				return err // renewed or finished meanwhile
			}
			if err := moveRun(ctx, q, d.workspace, r, agentrun.Unknown, "The agent's lease expired; its work may be incomplete. Requeue or cancel the run."); err != nil {
				return err
			}
			if err := runChanged(ctx, q, nil, meta, d.workspace, d.id, "agent_run.lease_lost", map[string]any{"fence": r.Fence}); err != nil {
				return err
			}
			return notifyRun(ctx, q, d.workspace, r, "agent", "An agent stopped reporting; the run is unknown until someone requeues or cancels it.", nil, r.RequestedBy)
		}))
	}
	approvals, err := list(`SELECT workspace_id, id FROM expired_agent_approvals(100)`)
	if err != nil {
		return errors.Join(append(errs, err)...)
	}
	for _, d := range approvals {
		errs = append(errs, s.inWorkspaceTx(ctx, d.workspace, func(q *tenantTx) error {
			var run uuid.UUID
			if err := q.tx.QueryRow(ctx, `SELECT run_id FROM agent_approvals WHERE workspace_id = $1 AND id = $2`, d.workspace, d.id).Scan(&run); err != nil {
				return err
			}
			r, err := loadRun(ctx, q, d.workspace, run, true)
			if err != nil {
				return err
			}
			tag, err := q.tx.Exec(ctx, `UPDATE agent_approvals SET state = 'expired' WHERE workspace_id = $1 AND id = $2 AND state = 'pending' AND expires_at < now()`, d.workspace, d.id)
			if err != nil || tag.RowsAffected() == 0 {
				return err
			}
			failed := r.State == agentrun.Queued || r.State == agentrun.WaitingApproval
			if failed {
				if err := moveRun(ctx, q, d.workspace, r, agentrun.Failed, "An approval expired before anyone decided it."); err != nil {
					return err
				}
			}
			if err := runChanged(ctx, q, nil, meta, d.workspace, run, "approval.expired", map[string]any{"approvalId": d.id}); err != nil {
				return err
			}
			if !failed {
				return nil
			}
			return notifyRun(ctx, q, d.workspace, r, "agent", "An approval for an agent run expired; the run failed.", nil, r.RequestedBy)
		}))
	}
	return errors.Join(errs...)
}

type agentReaperArgs struct{}

func (agentReaperArgs) Kind() string { return "schoty_agent_reaper" }

type agentReaperWorker struct {
	river.WorkerDefaults[agentReaperArgs]
	s *Service
}

func (w *agentReaperWorker) Work(ctx context.Context, _ *river.Job[agentReaperArgs]) error {
	err := w.s.ReapAgentRuns(ctx)
	if err != nil {
		slog.Warn("agent reaper", "err", err)
	}
	return err
}

// RegisterAgentReaper adds a 30-second tick that expires leases and approvals.
func (s *Service) RegisterAgentReaper(cfg *river.Config) {
	river.AddWorker(cfg.Workers, &agentReaperWorker{s: s})
	cfg.Queues["agent_reaper"] = river.QueueConfig{MaxWorkers: 1}
	cfg.PeriodicJobs = append(cfg.PeriodicJobs, river.NewPeriodicJob(river.PeriodicInterval(30*time.Second), func() (river.JobArgs, *river.InsertOpts) {
		return agentReaperArgs{}, &river.InsertOpts{Queue: "agent_reaper", MaxAttempts: 1, UniqueOpts: river.UniqueOpts{ByState: []rivertype.JobState{
			rivertype.JobStateAvailable, rivertype.JobStatePending, rivertype.JobStateRunning, rivertype.JobStateRetryable, rivertype.JobStateScheduled}}}
	}, &river.PeriodicJobOpts{RunOnStart: true}))
}

// validQuestion is a question's Markdown: 1–8,000 characters without NUL (ADR 0077).
func validQuestion(v any) bool {
	q, ok := v.(string)
	n := utf8.RuneCountInString(q)
	return ok && strings.TrimSpace(q) != "" && n <= maxAnswer && !strings.ContainsRune(q, 0)
}

// validPermission is an out-of-plan tool request (ADR 0078): a tool name and its input.
func validPermission(payload map[string]any) bool {
	tool, ok := payload["tool"].(string)
	_, hasInput := payload["input"]
	return ok && agentrun.ValidTool(tool) && hasInput && len(payload) == 2
}

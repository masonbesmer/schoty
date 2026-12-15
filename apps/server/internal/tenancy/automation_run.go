package tenancy

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"schoty/internal/api"
	"schoty/internal/automation"
	"schoty/internal/db"
	"schoty/internal/db/sqlcdb"
	"schoty/internal/git"
	flow "schoty/internal/workflow"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/riverdriver/riverpgxv5"
	"github.com/riverqueue/river/rivertype"
)

// Automation execution (ADR 0043). Triggers are matched in the transaction of their
// cause; a run is unique per rule and trigger key; each step commits with its effect.

const (
	automationRunsPerHour = 1000
	automationQueue       = "automation"
	webhookTimeout        = 10 * time.Second
)

type automationRunArgs struct {
	Workspace uuid.UUID `json:"workspace"`
	Run       uuid.UUID `json:"run"`
}

// automationRunAttempts is how often River runs a run's job before it fails the run.
const automationRunAttempts = 5

func (automationRunArgs) Kind() string { return "schoty_automation_run" }

func (automationRunArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: automationQueue, MaxAttempts: automationRunAttempts}
}

// inserter is an insert-only River client for jobs queued in the caller's transaction.
var inserter = sync.OnceValue(func() *river.Client[pgx.Tx] {
	c, err := river.NewClient(riverpgxv5.New(nil), &river.Config{})
	if err != nil {
		panic(fmt.Errorf("job inserter: %w", err))
	}
	return c
})

// enqueueRun inserts the run's job in the caller's transaction (at a time, for delays).
func enqueueRun(ctx context.Context, tx pgx.Tx, workspace, run uuid.UUID, at *time.Time) error {
	opts := &river.InsertOpts{}
	if at != nil {
		opts.ScheduledAt = *at
	}
	_, err := inserter().InsertTx(ctx, tx, automationRunArgs{Workspace: workspace, Run: run}, opts)
	return err
}

// automationJobKey carries the id of the River job that executes a run (QA A10-1).
type automationJobKey struct{}

// WithAutomationJob marks ctx as executing in River job id. A run can have several jobs (a
// delay schedules its own), and only the job that claimed a webhook step sends and retries it.
func WithAutomationJob(ctx context.Context, job int64) context.Context {
	return context.WithValue(ctx, automationJobKey{}, job)
}

func automationJobOf(ctx context.Context) *int64 {
	if job, ok := ctx.Value(automationJobKey{}).(int64); ok {
		return &job
	}
	return nil
}

// closeWaitingSteps marks the steps a finished run still waits on as canceled, so the run
// history does not show a delay or a webhook retry that will never happen (QA A10-2).
const closeWaitingSteps = `UPDATE automation_steps SET status = 'canceled', finished_at = now()
	WHERE workspace_id = $1 AND run_id = $2 AND status = 'waiting'`

// causation is carried in the context of a step so the triggers it causes know their depth.
type causationKey struct{}

type causation struct {
	run   uuid.UUID
	depth int
}

func withCausation(ctx context.Context, run uuid.UUID, depth int) context.Context {
	return context.WithValue(ctx, causationKey{}, causation{run, depth})
}

// automationRunOf is the automation run a step belongs to, if any.
func automationRunOf(ctx context.Context) *uuid.UUID {
	if c, ok := ctx.Value(causationKey{}).(causation); ok {
		return &c.run
	}
	return nil
}

// agentCausation gives a write by actor the causation of the automation run that queued a
// run actor (an agent identity) holds a lease on, the deepest if several, so a loop through
// automation and agents still reaches automation.MaxDepth.
func agentCausation(ctx context.Context, q *tenantTx, workspace, actor uuid.UUID) (context.Context, error) {
	var run uuid.UUID
	var depth int
	err := q.tx.QueryRow(ctx, `SELECT a.id, a.depth FROM agent_runs r JOIN automation_runs a ON (a.workspace_id, a.id) = (r.workspace_id, r.automation_run_id)
		WHERE r.workspace_id = $1 AND r.agent_user_id = $2 AND r.state IN ('leased', 'running', 'waiting_approval', 'cancel_requested')
		ORDER BY a.depth DESC LIMIT 1`, workspace, actor).Scan(&run, &depth)
	if errors.Is(err, pgx.ErrNoRows) {
		return ctx, nil
	} else if err != nil {
		return ctx, err
	}
	return withCausation(ctx, run, depth), nil
}

// matchAutomations starts runs of enabled rules in the issue's project whose trigger
// matches. It runs inside the cause's transaction, so a rolled-back change starts nothing.
// actor (nil for provider deliveries) is who made the change; outside an automation step
// an agent's change carries its run's automation depth (agentCausation).
func matchAutomations(ctx context.Context, q *tenantTx, workspace uuid.UUID, actor *uuid.UUID, trigger string, issue uuid.UUID, detail string) error {
	rows, err := q.tx.Query(ctx, `SELECT r.id, r.published_version, v.definition->'trigger' FROM automation_rules r
		JOIN automation_rule_versions v ON (v.workspace_id, v.rule_id, v.number) = (r.workspace_id, r.id, r.published_version)
		WHERE r.workspace_id = $1 AND r.enabled AND r.trigger_type = $2
		AND r.project_id = (SELECT project_id FROM issues WHERE workspace_id = $1 AND id = $3)`, workspace, trigger, issue)
	if err != nil {
		return err
	}
	type match struct {
		rule    uuid.UUID
		version int32
		trigger automation.Trigger
	}
	matches, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (match, error) {
		var m match
		var raw []byte
		if err := r.Scan(&m.rule, &m.version, &raw); err != nil {
			return m, err
		}
		return m, json.Unmarshal(raw, &m.trigger)
	})
	if err != nil || len(matches) == 0 {
		return err
	}
	if actor != nil && automationRunOf(ctx) == nil {
		if ctx, err = agentCausation(ctx, q, workspace, *actor); err != nil {
			return err
		}
	}
	var xact int64
	if err := q.tx.QueryRow(ctx, `SELECT pg_current_xact_id()::text::bigint`).Scan(&xact); err != nil {
		return err
	}
	key := trigger + ":" + issue.String() + ":" + strconv.FormatInt(xact, 10) + ":" + detail
	for _, m := range matches {
		if trigger == automation.GitPullRequest && !slices.Contains(m.trigger.States, detail) ||
			trigger == automation.GitCI && !slices.Contains(m.trigger.Statuses, detail) {
			continue
		}
		if err := startRun(ctx, q, workspace, m.rule, m.version, trigger, key, &issue); err != nil {
			return err
		}
	}
	return nil
}

// startRun inserts a run (once per rule and key) and its job, unless the causation depth
// or the workspace's hourly limit is reached; those are counted on the rule.
func startRun(ctx context.Context, q *tenantTx, workspace, rule uuid.UUID, version int32, trigger, key string, issue *uuid.UUID) error {
	depth := 0
	var parent *uuid.UUID
	if c, ok := ctx.Value(causationKey{}).(causation); ok {
		depth, parent = c.depth+1, &c.run
	}
	skip := ""
	if depth > automation.MaxDepth {
		skip = "depth_limit"
	} else {
		var recent int64
		if err := q.tx.QueryRow(ctx, `SELECT count(*) FROM automation_runs WHERE workspace_id = $1 AND created_at > now() - interval '1 hour'`, workspace).Scan(&recent); err != nil {
			return err
		}
		if recent >= automationRunsPerHour {
			skip = "rate_limited"
		}
	}
	if skip != "" {
		_, err := q.tx.Exec(ctx, `UPDATE automation_rules SET skipped_runs = skipped_runs + 1, last_skip_reason = $3 WHERE workspace_id = $1 AND id = $2`, workspace, rule, skip)
		return err
	}
	var run uuid.UUID
	err := q.tx.QueryRow(ctx, `INSERT INTO automation_runs (workspace_id, rule_id, rule_version, trigger_key, trigger_type, issue_id, depth, causation_run)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT DO NOTHING RETURNING id`, workspace, rule, version, key, trigger, issue, depth, parent).Scan(&run)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil // already started for this trigger
	} else if err != nil {
		return err
	}
	return enqueueRun(ctx, q.tx, workspace, run, nil)
}

// issueSnapshot is what conditions and dry runs see.
type issueSnapshot struct {
	automation.Issue
	Key       string
	Row       sqlcdb.Issue
	CreatorID *uuid.UUID
}

// readIssue locks a non-trashed issue the actor can read, without a version check.
func (m issueMutation) readIssue(ctx context.Context, id uuid.UUID) (sqlcdb.Issue, Project, error) {
	row, err := m.q.LockIssue(ctx, sqlcdb.LockIssueParams{WorkspaceID: m.workspace, ID: id})
	if err != nil {
		return row, Project{}, missingIssue(err)
	}
	if row.DeletedAt != nil {
		return row, Project{}, ErrNotFound
	}
	p, err := getProject(ctx, m.q, m.actor, m.workspace, row.ProjectID, m.policy)
	if err == nil && !p.Policy.CanRead() {
		err = ErrNotFound
	}
	return row, p, err
}

func (m issueMutation) snapshot(ctx context.Context, row sqlcdb.Issue, p Project) (issueSnapshot, error) {
	s := issueSnapshot{Row: row, Key: fmt.Sprintf("%s-%d", p.Key, row.Number), CreatorID: row.CreatorID}
	s.Issue = automation.Issue{Priority: row.Priority, Status: row.Status, Type: row.TypeKey, Title: row.Title, MilestoneID: row.MilestoneID}
	if err := m.q.tx.QueryRow(ctx, `SELECT `+issueCategory+` FROM issues i `+categoryJoins+` WHERE i.workspace_id = $1 AND i.id = $2`, m.workspace, row.ID).
		Scan(&s.StatusCategory); err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return s, err
	}
	labels, err := m.q.ListIssueLabelIDs(ctx, sqlcdb.ListIssueLabelIDsParams{WorkspaceID: m.workspace, IssueIds: []uuid.UUID{row.ID}})
	if err != nil {
		return s, err
	}
	for _, l := range labels {
		s.LabelIDs = append(s.LabelIDs, l.LabelID)
	}
	if s.AssigneeIDs, err = m.q.GetStoredIssueAssignees(ctx, sqlcdb.GetStoredIssueAssigneesParams{WorkspaceID: m.workspace, IssueID: row.ID}); err != nil {
		return s, err
	}
	return s, nil
}

// bulkChangesOf maps an update or transition action to the bulk edit changes, so it runs
// through the same validation as a person's edit.
func bulkChangesOf(a automation.Action, now time.Time) BulkChanges {
	c := BulkChanges{Priority: a.Priority, AddLabels: a.AddLabelIDs, RemoveLabels: a.RemoveLabelIDs,
		AddAssignees: a.AddAssigneeIDs, RemoveAssignees: a.RemoveAssigneeIDs}
	if a.MilestoneID != nil {
		c.Milestone = &MilestoneChange{ID: a.MilestoneID}
	} else if a.ClearMilestone {
		c.Milestone = &MilestoneChange{}
	}
	if a.DueInDays != nil {
		c.DueDate = &pgtype.Date{Time: time.Date(now.Year(), now.Month(), now.Day()+*a.DueInDays, 0, 0, 0, 0, time.UTC), Valid: true}
	}
	if a.Type == automation.ActionTransition {
		c.Status = &a.ToStatus
	}
	return c
}

func textDocument(text string) api.RichTextDoc {
	return api.RichTextDoc{Type: "doc", SchemaVersion: 1, Content: []api.RichTextNode{{Type: "paragraph",
		Content: &[]api.RichTextNode{{Type: "text", Text: &text}}}}}
}

// recipients resolves a notify action against the snapshot.
func (a automationRecipients) resolve(s issueSnapshot) []uuid.UUID {
	out := slices.Clone(a.users)
	if slices.Contains(a.kinds, "assignees") {
		out = append(out, s.AssigneeIDs...)
	}
	if slices.Contains(a.kinds, "creator") && s.CreatorID != nil {
		out = append(out, *s.CreatorID)
	}
	return out
}

type automationRecipients struct {
	kinds []string
	users []uuid.UUID
}

// describeAction validates an action read-only for a dry run and says what it would do.
func (m issueMutation) describeAction(ctx context.Context, project uuid.UUID, a automation.Action, s *issueSnapshot) (string, error) {
	switch a.Type {
	case automation.ActionUpdate, automation.ActionTransition:
		if s == nil {
			return "Would change the triggering issue.", ErrNotFound
		}
		desc := "Would update " + s.Key + "."
		if a.Type == automation.ActionTransition {
			desc = "Would move " + s.Key + " to " + a.ToStatus + "."
			if s.Status == a.ToStatus {
				return s.Key + " is already in " + a.ToStatus + "; nothing would change.", nil
			}
			def, open, err := m.boundFlow(ctx, project, s.Type, true)
			if err != nil {
				return desc, err
			}
			var edges []api.WorkflowTransition
			for _, e := range def.Transitions {
				if e.From == s.Status && e.To == a.ToStatus {
					edges = append(edges, e)
				}
			}
			if len(edges) == 0 && slices.Contains(directStatuses(def, open, s.Status), a.ToStatus) {
				return desc, nil
			}
			if len(edges) != 1 {
				return desc, ErrTransitionUnavailable
			}
			return m.describeTransitionRules(ctx, project, desc, edges[0], def, s)
		}
		if len(a.AddLabelIDs) > 0 {
			if err := m.validateLabels(ctx, project, a.AddLabelIDs); err != nil {
				return desc, err
			}
		}
		if len(a.AddAssigneeIDs) > 0 {
			if err := m.validateAssignees(ctx, project, a.AddAssigneeIDs); err != nil {
				return desc, err
			}
		}
		if a.MilestoneID != nil {
			row := s.Row
			if err := m.applyMilestone(ctx, &row, project, &MilestoneChange{ID: a.MilestoneID}); err != nil {
				return desc, err
			}
		}
		return desc, nil
	case automation.ActionComment:
		if s == nil {
			return "Would comment on the triggering issue.", ErrNotFound
		}
		return "Would comment on " + s.Key + ".", nil
	case automation.ActionCreate:
		return "Would create an issue in this project.", nil
	case automation.ActionNotify:
		if s == nil {
			return "Would notify people about the triggering issue.", ErrNotFound
		}
		n := len(automationRecipients{a.Recipients, a.UserIDs}.resolve(*s))
		return fmt.Sprintf("Would notify up to %d people about %s.", n, s.Key), nil
	case automation.ActionWebhook:
		u, _ := url.Parse(a.URL)
		return "Would send a signed POST to " + u.Host + " (not sent in a dry run).", nil
	case automation.ActionAgentQueue:
		if s == nil {
			return "Would queue an agent run on the triggering issue.", ErrNotFound
		}
		plan, err := m.planAgentRun(ctx, s.Row.ID, *a.PipelineID, *a.AgentProfileID)
		if err != nil {
			return "Would queue an agent run on " + s.Key + ".", err
		}
		return "Would queue " + plan.pipelineName + " for " + plan.profile.DisplayName + " on " + s.Key + ".", nil
	}
	return "", errors.New("unknown action")
}

// ExecuteAutomationRun advances a run as far as it can. final means River will not retry,
// so a transient error fails the run instead.
func (s *Service) ExecuteAutomationRun(ctx context.Context, workspace, runID uuid.UUID, final bool) error {
	type loaded struct {
		rule, project, owner uuid.UUID
		runAs                *uuid.UUID
		enabled              bool
		def                  automation.Definition
		issue                *uuid.UUID
		depth                int
		status               string
	}
	var l loaded
	err := db.InWorkspaceTx(ctx, s.pool, workspace, func(tx pgx.Tx) error {
		var raw []byte
		var owner *uuid.UUID
		err := tx.QueryRow(ctx, `SELECT r.rule_id, a.project_id, a.owner_id, v.run_as, a.enabled, v.definition, r.issue_id, r.depth, r.status
			FROM automation_runs r JOIN automation_rules a ON (a.workspace_id, a.id) = (r.workspace_id, r.rule_id)
			JOIN automation_rule_versions v ON (v.workspace_id, v.rule_id, v.number) = (r.workspace_id, r.rule_id, r.rule_version)
			WHERE r.workspace_id = $1 AND r.id = $2`, workspace, runID).Scan(&l.rule, &l.project, &owner, &l.runAs, &l.enabled, &raw, &l.issue, &l.depth, &l.status)
		if err != nil {
			return err
		}
		if owner != nil {
			l.owner = *owner
		}
		return json.Unmarshal(raw, &l.def)
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil // rule or run deleted
	} else if err != nil {
		return err
	}
	switch l.status {
	case "succeeded", "failed", "canceled":
		return nil
	}
	if !l.enabled {
		return s.finishRun(ctx, workspace, runID, "canceled", "The rule was disabled.")
	}
	ctx = withCausation(ctx, runID, l.depth)
	meta := AuditMeta{RequestID: "automation-" + runID.String()}
	// A rule runs as its service identity when it has one (ADR 0044), else as its owner.
	actor, reason, lostMessage := l.owner, "owner_lost_access", "The rule's owner can no longer administer the project; the rule was disabled."
	if l.runAs != nil {
		actor, reason, lostMessage = *l.runAs, "run_as_lost_access", "The rule's service identity is disabled or can no longer edit issues in the project; the rule was disabled."
	}
	for range automation.MaxNodes + 2 {
		next, err := s.automationStep(ctx, workspace, runID, l.rule, l.project, actor, l.runAs != nil, l.def, l.issue, meta, final)
		if errors.Is(err, ErrNotFound) || errors.Is(err, ErrForbidden) {
			err = errOwnerLost{} // the identity is no longer an active member of the workspace
		}
		var lost errOwnerLost
		switch {
		case errors.As(err, &lost):
			if lost.twoFactor {
				reason, lostMessage = "owner_two_factor", "The workspace requires two-factor authentication and the rule's owner has none; the rule was disabled."
			}
			if err := s.disableRule(ctx, workspace, l.rule, reason); err != nil {
				return err
			}
			return s.finishRun(ctx, workspace, runID, "failed", lostMessage)
		case err != nil && final:
			slog.Warn("automation step failed", "workspace", workspace, "run", runID, "err", err)
			return s.finishRun(ctx, workspace, runID, "failed", "A step kept failing: "+automationErrorText(err))
		case err != nil:
			return err
		case !next:
			return nil
		}
	}
	return nil
}

// errOwnerLost: the rule's identity can no longer act; twoFactor when the workspace's
// two-factor policy refuses its owner (ADR 0057).
type errOwnerLost struct{ twoFactor bool }

func (errOwnerLost) Error() string { return "automation: owner lost access" }

func automationErrorText(err error) string {
	switch {
	case errors.Is(err, errWebhookFailed):
		return err.Error()
	case errors.Is(err, ErrVersionStale):
		return "the issue kept changing."
	}
	return "unexpected error."
}

func (s *Service) finishRun(ctx context.Context, workspace, run uuid.UUID, status, message string) error {
	return db.InWorkspaceTx(ctx, s.pool, workspace, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `UPDATE automation_runs SET status = $3, error = NULLIF($4, ''), finished_at = now()
			WHERE workspace_id = $1 AND id = $2 AND status NOT IN ('succeeded', 'failed', 'canceled')`, workspace, run, status, message)
		if err == nil && tag.RowsAffected() > 0 {
			_, err = tx.Exec(ctx, closeWaitingSteps, workspace, run)
		}
		return err
	})
}

func (s *Service) disableRule(ctx context.Context, workspace, rule uuid.UUID, reason string) error {
	return db.InWorkspaceTx(ctx, s.pool, workspace, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE automation_rules SET enabled = false, disabled_reason = $3, next_run_at = NULL, version = version + 1, updated_at = now()
			WHERE workspace_id = $1 AND id = $2`, workspace, rule, reason)
		return err
	})
}

var errWebhookFailed = errors.New("webhook failed")

// webhookRefused is a webhook the address policy refuses (ADR 0043), or one the destination
// answered with a status other than 2xx, 429 or 5xx (ADR 0131). Sending it again cannot
// succeed, so its step fails at once instead of being retried.
type webhookRefused struct{ reason string }

func (e webhookRefused) Error() string { return errWebhookFailed.Error() + ": " + e.reason }
func (webhookRefused) Unwrap() error   { return errWebhookFailed }

// selfWebhook reports whether a webhook URL names this server's own host.
func (s *Service) selfWebhook(raw string) bool {
	u, err := url.Parse(raw)
	return err == nil && s.baseURL != nil && strings.EqualFold(strings.TrimSuffix(u.Hostname(), "."), s.baseURL.Hostname())
}

// automationStep performs the next ready step in its own transaction, as the rule owner
// (who must administer the project) or its service identity (which must be able to edit
// issues in it). It returns false when the run is finished, waiting, or failed. final means
// River will not retry, so a webhook that cannot be delivered fails its step.
func (s *Service) automationStep(ctx context.Context, workspace, runID, ruleID, project, owner uuid.UUID, service bool, def automation.Definition, issueID *uuid.UUID, meta AuditMeta, final bool) (bool, error) {
	// Outbound webhooks are sent outside the transaction, after their step is claimed; the
	// outcome is then recorded.
	var webhook *pendingWebhook
	next := false
	err := s.inWorkspace(ctx, owner, workspace, true, getWorkspace, func(q *tenantTx, current Workspace) error {
		if current.TwoFactorBlocked() {
			return errOwnerLost{twoFactor: true}
		}
		m := issueMutation{q: q, actor: owner, workspace: workspace, policy: current.policy()}
		p, err := getProject(ctx, q, owner, workspace, project, current.policy())
		if errors.Is(err, ErrNotFound) || errors.Is(err, ErrForbidden) || err == nil && !(service && p.Policy.CanMutateIssues() || !service && p.Policy.CanAdminister()) {
			return errOwnerLost{}
		} else if err != nil {
			return err
		}
		var status string
		if err := q.tx.QueryRow(ctx, `SELECT status FROM automation_runs WHERE workspace_id = $1 AND id = $2 FOR UPDATE`, workspace, runID).Scan(&status); err != nil {
			return err
		}
		if status == "succeeded" || status == "failed" || status == "canceled" {
			return nil
		}
		// other: the step is claimed by another job of the run that River still runs or retries.
		rows, err := q.tx.Query(ctx, `SELECT s.node_id, s.status, s.outcome, s.scheduled_at,
			s.job_id IS NOT NULL AND s.job_id IS DISTINCT FROM $3 AND EXISTS (SELECT 1 FROM river_job j WHERE j.id = s.job_id
				AND j.state IN ('available', 'pending', 'retryable', 'running', 'scheduled'))
			FROM automation_steps s WHERE s.workspace_id = $1 AND s.run_id = $2`, workspace, runID, automationJobOf(ctx))
		if err != nil {
			return err
		}
		finished, started := map[string]string{}, map[string]bool{}
		var due []string
		waiting, retrying := false, false
		for rows.Next() {
			var node, st string
			var outcome *string
			var at *time.Time
			var other bool
			if err := rows.Scan(&node, &st, &outcome, &at, &other); err != nil {
				rows.Close()
				return err
			}
			if n, ok := def.Node(node); ok && n.Type == "action" && st == "waiting" {
				if other {
					// Another job sends or retries this webhook (QA A10-1): it is neither ready here
					// nor finished, and that job completes the run.
					started[node], retrying = true, true
				}
				continue // otherwise an attempt failed and this job retries it (QA A10-7): the action is ready again
			}
			started[node] = true
			switch {
			case st == "succeeded" && outcome != nil:
				finished[node] = *outcome
			case st == "waiting" && at != nil && !at.After(time.Now()):
				due = append(due, node)
			case st == "waiting":
				waiting = true
			}
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
		if len(due) > 0 {
			next = true
			_, err := q.tx.Exec(ctx, `UPDATE automation_steps SET status = 'succeeded', outcome = 'done', finished_at = now()
				WHERE workspace_id = $1 AND run_id = $2 AND node_id = $3`, workspace, runID, due[0])
			if err == nil {
				_, err = q.tx.Exec(ctx, `UPDATE automation_runs SET status = 'running' WHERE workspace_id = $1 AND id = $2`, workspace, runID)
			}
			return err
		}
		ready := automation.Ready(def, finished, started)
		if len(ready) == 0 {
			if retrying {
				return nil // the job retrying the webhook finishes the run
			}
			state := "succeeded"
			if waiting {
				state = "waiting"
			}
			_, err := q.tx.Exec(ctx, `UPDATE automation_runs SET status = $3, finished_at = CASE WHEN $3 = 'succeeded' THEN now() END
				WHERE workspace_id = $1 AND id = $2`, workspace, runID, state)
			return err
		}
		next = true
		node, _ := def.Node(ready[0])
		record := func(outcome string) error {
			_, err := q.tx.Exec(ctx, `INSERT INTO automation_steps (workspace_id, run_id, node_id, status, outcome, finished_at)
				VALUES ($1, $2, $3, 'succeeded', $4, now())`, workspace, runID, node.ID, outcome)
			if err == nil {
				_, err = q.tx.Exec(ctx, `UPDATE automation_runs SET status = 'running' WHERE workspace_id = $1 AND id = $2 AND status <> 'running'`, workspace, runID)
			}
			return err
		}
		var snap *issueSnapshot
		if issueID != nil {
			row, ip, err := m.readIssue(ctx, *issueID)
			if err == nil && ip.ID == project {
				sn, err := m.snapshot(ctx, row, ip)
				if err != nil {
					return err
				}
				snap = &sn
			} else if err != nil && !errors.Is(err, ErrNotFound) && !errors.Is(err, ErrForbidden) {
				return err
			}
		}
		fail := func(cause error) error { return stepFailed{node: node.ID, cause: cause} }
		switch node.Type {
		case "condition":
			if snap == nil {
				return fail(ErrNotFound)
			}
			return record(strconv.FormatBool(automation.Evaluate(*node.Condition, snap.Issue)))
		case "delay":
			at := time.Now().Add(time.Duration(node.DelaySeconds) * time.Second)
			if _, err := q.tx.Exec(ctx, `INSERT INTO automation_steps (workspace_id, run_id, node_id, status, scheduled_at) VALUES ($1, $2, $3, 'waiting', $4)`,
				workspace, runID, node.ID, at); err != nil {
				return err
			}
			return enqueueRun(ctx, q.tx, workspace, runID, &at)
		}
		a := *node.Action
		if a.Type == automation.ActionWebhook {
			secret, err := s.ruleSecretTx(ctx, q, workspace, ruleID)
			if err != nil {
				return fail(err)
			}
			// Claim the step for this job before sending, so another job of the run neither sends
			// it too nor counts its attempts (QA A10-1). attempts counts the attempts made.
			if _, err := q.tx.Exec(ctx, `INSERT INTO automation_steps (workspace_id, run_id, node_id, status, job_id) VALUES ($1, $2, $3, 'waiting', $4)
				ON CONFLICT (workspace_id, run_id, node_id) DO UPDATE SET attempts = automation_steps.attempts + 1, job_id = EXCLUDED.job_id`,
				workspace, runID, node.ID, automationJobOf(ctx)); err != nil {
				return err
			}
			if _, err := q.tx.Exec(ctx, `UPDATE automation_runs SET status = 'running' WHERE workspace_id = $1 AND id = $2 AND status <> 'running'`, workspace, runID); err != nil {
				return err
			}
			webhook = &pendingWebhook{url: a.URL, secret: secret, node: node.ID, run: runID, body: webhookBody(workspace, ruleID, runID, project, snap)}
			next = false
			return nil
		}
		if a.Type != automation.ActionCreate && snap == nil {
			return fail(ErrNotFound)
		}
		if err := s.applyAction(ctx, m, current, project, a, snap, meta); err != nil {
			if retryable(err) {
				return err
			}
			return fail(err)
		}
		return record("done")
	})
	var failed stepFailed
	switch {
	case errors.As(err, &failed):
		reason := describeFailure(failed.cause)
		if reason == unexpectedFailure {
			slog.Error("automation step failed", "workspace", workspace, "run", runID, "node", failed.node, "err", failed.cause)
		} else {
			slog.Warn("automation step failed", "workspace", workspace, "run", runID, "node", failed.node, "reason", reason)
		}
		return false, s.failStep(ctx, workspace, runID, failed.node, reason, false)
	case err != nil:
		return false, err
	case webhook != nil:
		if err := s.sendWebhook(ctx, *webhook); err != nil {
			var refused webhookRefused
			if errors.As(err, &refused) {
				slog.Warn("automation webhook refused", "workspace", workspace, "run", runID, "node", webhook.node, "reason", refused.reason)
				return false, s.failStep(ctx, workspace, runID, webhook.node, refused.Error()+".", true)
			}
			if final {
				slog.Warn("automation webhook failed", "workspace", workspace, "run", runID, "node", webhook.node, "err", err)
				return false, s.failStep(ctx, workspace, runID, webhook.node, err.Error()+".", true)
			}
			// Retried by River with backoff; the same delivery id is sent again. Meanwhile the run
			// history shows the attempt and its error (QA A10-7).
			if rerr := s.webhookRetrying(ctx, workspace, runID, webhook.node, err); rerr != nil {
				return false, rerr
			}
			return false, err
		}
		return true, db.InWorkspaceTx(ctx, s.pool, workspace, func(tx pgx.Tx) error {
			// Delivered: recorded even if the run was canceled while the request was in flight.
			_, err := tx.Exec(ctx, `UPDATE automation_steps SET status = 'succeeded', outcome = 'done', error = NULL, finished_at = now()
				WHERE workspace_id = $1 AND run_id = $2 AND node_id = $3 AND status IN ('waiting', 'canceled')`, workspace, runID, webhook.node)
			if err == nil {
				_, err = tx.Exec(ctx, `UPDATE automation_runs SET error = NULL WHERE workspace_id = $1 AND id = $2 AND status = 'running'`, workspace, runID)
			}
			return err
		})
	}
	return next, nil
}

type stepFailed struct {
	node  string
	cause error
}

func (e stepFailed) Error() string { return "automation: step " + e.node + " failed" }

// retryable errors are worth another attempt: a concurrent edit changed the issue.
func retryable(err error) bool {
	var stale IssueVersionError
	return errors.As(err, &stale) || errors.Is(err, ErrVersionStale)
}

// webhookRetrying records a webhook attempt that failed and will be retried: the step waits
// with the attempt's error, and the run says it is retrying.
func (s *Service) webhookRetrying(ctx context.Context, workspace, run uuid.UUID, node string, cause error) error {
	return db.InWorkspaceTx(ctx, s.pool, workspace, func(tx pgx.Tx) error {
		var attempts int32
		if err := tx.QueryRow(ctx, `UPDATE automation_steps SET error = $4 WHERE workspace_id = $1 AND run_id = $2 AND node_id = $3 AND status = 'waiting'
			RETURNING attempts`, workspace, run, node, cause.Error()+".").Scan(&attempts); errors.Is(err, pgx.ErrNoRows) {
			return nil // the step finished or the run was canceled meanwhile
		} else if err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `UPDATE automation_runs SET status = 'running', error = $3 WHERE workspace_id = $1 AND id = $2 AND status IN ('queued', 'running', 'waiting')`,
			workspace, run, fmt.Sprintf("Step %s, attempt %d of %d: %s; retrying.", node, attempts, automationRunAttempts, cause))
		return err
	})
}

// failStep fails a step and its run. claimed: the step's row already counts this attempt (a
// webhook claims its step before sending).
func (s *Service) failStep(ctx context.Context, workspace, run uuid.UUID, node, message string, claimed bool) error {
	return db.InWorkspaceTx(ctx, s.pool, workspace, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO automation_steps (workspace_id, run_id, node_id, status, error, finished_at) VALUES ($1, $2, $3, 'failed', $4, now())
			ON CONFLICT (workspace_id, run_id, node_id) DO UPDATE SET status = 'failed', error = EXCLUDED.error,
				attempts = automation_steps.attempts + CASE WHEN $5 THEN 0 ELSE 1 END, finished_at = now()`,
			workspace, run, node, message, claimed); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, closeWaitingSteps, workspace, run); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `UPDATE automation_runs SET status = 'failed', error = $3, finished_at = now() WHERE workspace_id = $1 AND id = $2`,
			workspace, run, "Step "+node+" failed: "+message)
		return err
	})
}

// applyAction performs a local action through the domain code in the step's transaction.
func (s *Service) applyAction(ctx context.Context, m issueMutation, current Workspace, project uuid.UUID, a automation.Action, snap *issueSnapshot, meta AuditMeta) error {
	switch a.Type {
	case automation.ActionUpdate, automation.ActionTransition:
		changes := bulkChangesOf(a, time.Now())
		if a.Type == automation.ActionTransition && snap.Status == a.ToStatus {
			return nil // already there
		}
		_, err := issueMutationIn(ctx, m.q, current, m.actor, m.workspace, meta, bulkAction(changes), "", false, [32]byte{}, bulkActivity(changes),
			bulkChange(ctx, BulkItem{ID: snap.Row.ID, Version: snap.Row.Version}, changes, meta))
		return err
	case automation.ActionComment:
		row, p, err := m.readIssue(ctx, snap.Row.ID)
		if err != nil {
			return err
		}
		if !p.Policy.CanComment() {
			return ErrForbidden
		}
		_, err = m.addComment(ctx, meta, row, p, nil, textDocument(a.Text))
		return err
	case automation.ActionCreate:
		in := IssueCreate{ProjectID: project, TemplateID: a.TemplateID}
		if a.Text != "" {
			title := a.Text
			in.Changes.Title = &title
		}
		_, err := issueMutationIn(ctx, m.q, current, m.actor, m.workspace, meta, "issue.created", "", false, [32]byte{}, nil, createIssueChange(ctx, in))
		return err
	case automation.ActionNotify:
		message := a.Text
		return m.notifyWith(ctx, "automation", snap.Row.ID, project, nil, automationRecipients{a.Recipients, a.UserIDs}.resolve(*snap), &message)
	case automation.ActionAgentQueue:
		// The same checks and queueing as the REST operation, as the rule's identity.
		plan, err := m.planAgentRun(ctx, snap.Row.ID, *a.PipelineID, *a.AgentProfileID)
		if err != nil {
			return err
		}
		run := automationRunOf(ctx)
		_, err = m.queueAgentRun(ctx, plan, run, meta)
		return err
	}
	return errors.New("unknown action")
}

// describeTransitionRules checks the transition's condition, validator and blocker warning
// as the run would (ADR 0043 dry run), but for the caller: role and approval rules depend on
// who moves the issue, and the rule acts as its owner or service identity, so the result
// says so when such rules decided it.
func (m issueMutation) describeTransitionRules(ctx context.Context, project uuid.UUID, desc string, edge api.WorkflowTransition,
	def api.WorkflowDefinition, s *issueSnapshot,
) (string, error) {
	p, err := getProject(ctx, m.q, m.actor, m.workspace, project, m.policy)
	if err != nil {
		return desc, err
	}
	state, err := m.transitionState(ctx, s.Row, p, def)
	if err != nil {
		return desc, err
	}
	personal := false
	for _, rule := range []*api.WorkflowRule{edge.Condition, edge.Validator} {
		flow.Visit(rule, func(r *api.WorkflowRule) { personal = personal || r.Kind == "role" || r.Kind == "approvals" })
	}
	if personal {
		desc += " Role and approval rules were checked for you; the rule acts as its owner or service identity."
	}
	if ok, kinds := flow.Explain(edge.Condition, state.leaf); !ok {
		return desc, TransitionRuleError{ErrTransitionUnavailable, kinds}
	}
	if ok, kinds := flow.Explain(edge.Validator, state.leaf); !ok {
		return desc, TransitionRuleError{ErrTransitionValidator, kinds}
	}
	if state.hasIncomplete("blocked-by") {
		return desc, ErrTransitionWarning
	}
	return desc, nil
}

type pendingWebhook struct {
	url, node string
	run       uuid.UUID
	secret    []byte
	body      []byte
}

func (s *Service) ruleSecretTx(ctx context.Context, q *tenantTx, workspace, rule uuid.UUID) ([]byte, error) {
	var sealed []byte
	if err := q.tx.QueryRow(ctx, `SELECT webhook_secret FROM automation_rules WHERE workspace_id = $1 AND id = $2`, workspace, rule).Scan(&sealed); err != nil {
		return nil, err
	}
	return s.ruleSecret(workspace, rule, sealed)
}

// webhookBody is minimal: ids, the issue key, status and priority; never descriptions.
func webhookBody(workspace, rule, run, project uuid.UUID, snap *issueSnapshot) []byte {
	body := map[string]any{"event": "automation.webhook", "workspaceId": workspace, "projectId": project, "ruleId": rule, "runId": run}
	if snap != nil {
		body["issue"] = map[string]any{"id": snap.Row.ID, "key": snap.Key, "status": snap.Status, "priority": snap.Priority}
	}
	raw, _ := json.Marshal(body)
	return raw
}

// Signature is "sha256=" + hex(HMAC-SHA256(secret, direction "." timestamp "." delivery "." body)).
// direction is "inbound" or "outbound", so an outbound delivery can never be replayed as
// an inbound trigger; the timestamp bounds replays of inbound deliveries.
func Signature(secret []byte, direction, timestamp, delivery string, body []byte) string {
	mac := hmac.New(sha256.New, secret)
	mac.Write([]byte(direction + "." + timestamp + "." + delivery + "."))
	mac.Write(body)
	return "sha256=" + hex.EncodeToString(mac.Sum(nil))
}

// webhookSkew is how far an inbound delivery's timestamp may be from now.
const webhookSkew = 5 * time.Minute

func (s *Service) sendWebhook(ctx context.Context, w pendingWebhook) error {
	if s.git == nil {
		return fmt.Errorf("%w: webhooks need the instance master key", errWebhookFailed)
	}
	ctx, cancel := context.WithTimeout(ctx, webhookTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, "POST", w.url, bytes.NewReader(w.body))
	if err != nil {
		return fmt.Errorf("%w: bad URL", errWebhookFailed)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "schoty-automation")
	req.Header.Set("X-Schoty-Event", "automation.webhook")
	// The delivery id names the run's step, not the body: a retry after the issue changed (its
	// status or priority are in the body) still carries the same id (QA A10 unconfirmed, ADR 0131).
	delivery := w.node + ":" + uuid.NewSHA1(uuid.NameSpaceOID, []byte(w.run.String()+"/"+w.node)).String()
	ts := strconv.FormatInt(time.Now().Unix(), 10)
	req.Header.Set("X-Schoty-Delivery", delivery)
	req.Header.Set("X-Schoty-Timestamp", ts)
	req.Header.Set("X-Schoty-Signature", Signature(w.secret, "outbound", ts, delivery, w.body))
	// Not the instance itself: a rule must not trigger its own inbound webhook.
	if s.selfWebhook(w.url) {
		return webhookRefused{"a rule cannot send webhooks to this server"}
	}
	res, err := s.git.webhookClient().Do(req)
	if errors.Is(err, git.ErrNonPublic) {
		return webhookRefused{"the destination is a private, loopback or reserved address, which rules may not call"}
	}
	if err != nil {
		return fmt.Errorf("%w: the destination could not be reached", errWebhookFailed)
	}
	defer res.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 64<<10))
	switch {
	case res.StatusCode/100 == 2:
	case res.StatusCode == http.StatusTooManyRequests || res.StatusCode/100 == 5:
		return fmt.Errorf("%w: the destination answered HTTP %d", errWebhookFailed, res.StatusCode)
	default:
		// A wrong URL or a refused payload does not change on a retry (QA A10-3, ADR 0131), as
		// for plugin deliveries (ADR 0053).
		return webhookRefused{fmt.Sprintf("the destination answered HTTP %d, which is not retried (only 429 and 5xx answers are)", res.StatusCode)}
	}
	return nil
}

// --- runs: list, retry, cancel ---

type AutomationStepRow struct {
	NodeID, Status          string
	Outcome, Error          *string
	Attempts                int32
	ScheduledAt, FinishedAt *time.Time
}

type AutomationRunRow struct {
	ID, RuleID   uuid.UUID
	RuleVersion  int32
	TriggerType  string
	IssueID      *uuid.UUID
	IssueKey     *string
	Status       string
	Depth        int32
	CausationRun *uuid.UUID
	Error        *string
	CreatedAt    time.Time
	FinishedAt   *time.Time
	Steps        []AutomationStepRow
}

const runColumns = `r.id, r.rule_id, r.rule_version, r.trigger_type, r.issue_id, p.key || '-' || i.number, r.status, r.depth, r.causation_run,
	r.error, r.created_at, r.finished_at`

// The issue key is shown only while the issue is still in the rule's project, whose
// administrators are the only readers of runs.
const runFrom = ` FROM automation_runs r JOIN automation_rules a ON (a.workspace_id, a.id) = (r.workspace_id, r.rule_id)
	LEFT JOIN issues i ON (i.workspace_id, i.id) = (r.workspace_id, r.issue_id) AND i.project_id = a.project_id
	LEFT JOIN projects p ON (p.workspace_id, p.id) = (i.workspace_id, i.project_id)`

func scanRun(row pgx.Row) (AutomationRunRow, error) {
	var r AutomationRunRow
	err := row.Scan(&r.ID, &r.RuleID, &r.RuleVersion, &r.TriggerType, &r.IssueID, &r.IssueKey, &r.Status, &r.Depth, &r.CausationRun,
		&r.Error, &r.CreatedAt, &r.FinishedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return r, ErrNotFound
	}
	return r, err
}

func (m issueMutation) runSteps(ctx context.Context, run *AutomationRunRow) error {
	rows, err := m.q.tx.Query(ctx, `SELECT node_id, status, outcome, error, attempts, scheduled_at, finished_at FROM automation_steps
		WHERE workspace_id = $1 AND run_id = $2 ORDER BY COALESCE(finished_at, scheduled_at)`, m.workspace, run.ID)
	if err != nil {
		return err
	}
	run.Steps, err = pgx.CollectRows(rows, func(r pgx.CollectableRow) (AutomationStepRow, error) {
		var s AutomationStepRow
		return s, r.Scan(&s.NodeID, &s.Status, &s.Outcome, &s.Error, &s.Attempts, &s.ScheduledAt, &s.FinishedAt)
	})
	return err
}

func (m issueMutation) automationRun(ctx context.Context, rule, id uuid.UUID) (AutomationRunRow, error) {
	run, err := scanRun(m.q.tx.QueryRow(ctx, `SELECT `+runColumns+runFrom+` WHERE r.workspace_id = $1 AND r.rule_id = $2 AND r.id = $3`, m.workspace, rule, id))
	if err != nil {
		return run, err
	}
	return run, m.runSteps(ctx, &run)
}

func (s *Service) ListAutomationRuns(ctx context.Context, actor, workspace, project, rule uuid.UUID, cursor *string, limit int32) ([]AutomationRunRow, *string, error) {
	var out []AutomationRunRow
	var next *string
	err := s.inAutomations(ctx, actor, workspace, project, false, func(m issueMutation, _ Project) error {
		if _, err := m.rule(ctx, project, rule, false); err != nil {
			return err
		}
		if limit <= 0 || limit > 100 {
			limit = 50
		}
		before, err := pageStart(cursor, limit)
		if err != nil {
			return err
		}
		if cursor == nil {
			before = uuid.Max
		}
		rows, err := m.q.tx.Query(ctx, `SELECT `+runColumns+runFrom+` WHERE r.workspace_id = $1 AND r.rule_id = $2 AND r.id < $3 ORDER BY r.id DESC LIMIT $4`,
			workspace, rule, before, limit+1)
		if err != nil {
			return err
		}
		out, err = pgx.CollectRows(rows, func(r pgx.CollectableRow) (AutomationRunRow, error) { return scanRun(r) })
		if err != nil {
			return err
		}
		if len(out) > int(limit) {
			out = out[:limit]
			next = encodeCursor(out[len(out)-1].ID)
		}
		for i := range out {
			if err := m.runSteps(ctx, &out[i]); err != nil {
				return err
			}
		}
		return nil
	})
	if out == nil {
		out = []AutomationRunRow{}
	}
	return out, next, err
}

func (s *Service) GetAutomationRun(ctx context.Context, actor, workspace, project, rule, id uuid.UUID) (AutomationRunRow, error) {
	var out AutomationRunRow
	err := s.inAutomations(ctx, actor, workspace, project, false, func(m issueMutation, _ Project) error {
		if _, err := m.rule(ctx, project, rule, false); err != nil {
			return err
		}
		var err error
		out, err = m.automationRun(ctx, rule, id)
		return err
	})
	return out, err
}

// RetryAutomationRun runs a failed run again from its failed steps.
func (s *Service) RetryAutomationRun(ctx context.Context, actor, workspace, project, rule, id uuid.UUID, meta AuditMeta) (AutomationRunRow, error) {
	return s.changeRun(ctx, actor, workspace, project, rule, id, meta, func(m issueMutation, run AutomationRunRow) error {
		if run.Status != "failed" {
			return ErrAutomationRunState
		}
		// Steps closed when the run failed (a delay or a webhook beside the failed step) run again.
		if _, err := m.q.tx.Exec(ctx, `DELETE FROM automation_steps WHERE workspace_id = $1 AND run_id = $2 AND status IN ('failed', 'canceled')`, workspace, id); err != nil {
			return err
		}
		if _, err := m.q.tx.Exec(ctx, `UPDATE automation_runs SET status = 'queued', error = NULL, finished_at = NULL WHERE workspace_id = $1 AND id = $2`, workspace, id); err != nil {
			return err
		}
		return enqueueRun(ctx, m.q.tx, workspace, id, nil)
	})
}

// CancelAutomationRun stops a run before its next step.
func (s *Service) CancelAutomationRun(ctx context.Context, actor, workspace, project, rule, id uuid.UUID, meta AuditMeta) (AutomationRunRow, error) {
	return s.changeRun(ctx, actor, workspace, project, rule, id, meta, func(m issueMutation, run AutomationRunRow) error {
		if run.Status != "queued" && run.Status != "running" && run.Status != "waiting" {
			return ErrAutomationRunState
		}
		if _, err := m.q.tx.Exec(ctx, `UPDATE automation_runs SET status = 'canceled', error = 'Canceled by a person.', finished_at = now()
			WHERE workspace_id = $1 AND id = $2`, workspace, id); err != nil {
			return err
		}
		_, err := m.q.tx.Exec(ctx, closeWaitingSteps, workspace, id)
		return err
	})
}

func (s *Service) changeRun(ctx context.Context, actor, workspace, project, rule, id uuid.UUID, meta AuditMeta, fn func(issueMutation, AutomationRunRow) error) (AutomationRunRow, error) {
	var out AutomationRunRow
	err := s.inAutomations(ctx, actor, workspace, project, true, func(m issueMutation, _ Project) error {
		if _, err := m.rule(ctx, project, rule, false); err != nil {
			return err
		}
		if _, err := m.q.tx.Exec(ctx, `SELECT 1 FROM automation_runs WHERE workspace_id = $1 AND id = $2 FOR UPDATE`, workspace, id); err != nil {
			return err
		}
		run, err := m.automationRun(ctx, rule, id)
		if err != nil {
			return err
		}
		if err := fn(m, run); err != nil {
			return err
		}
		if err := gitAudit(ctx, m.q, actor, meta, workspace, "automation.run_changed", "automation_run", id, nil); err != nil {
			return err
		}
		out, err = m.automationRun(ctx, rule, id)
		return err
	})
	return out, err
}

// --- schedules and inbound webhooks ---

// RunDueAutomations starts runs of scheduled rules: one per occurrence (the trigger key is
// the occurrence time), only the latest when several were missed.
func (s *Service) RunDueAutomations(ctx context.Context, now time.Time) error {
	rows, err := s.pool.Query(ctx, `SELECT workspace_id, id FROM due_automation_rules($1, 50)`, now)
	if err != nil {
		return err
	}
	type due struct{ workspace, id uuid.UUID }
	list, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (due, error) {
		var d due
		return d, r.Scan(&d.workspace, &d.id)
	})
	if err != nil {
		return err
	}
	var errs []error
	for _, d := range list {
		errs = append(errs, db.InWorkspaceTx(ctx, s.pool, d.workspace, func(tx pgx.Tx) error {
			q := s.tenantTx(tx)
			var version int32
			var at *time.Time
			var raw []byte
			err := tx.QueryRow(ctx, `SELECT r.published_version, r.next_run_at, v.definition FROM automation_rules r
				JOIN automation_rule_versions v ON (v.workspace_id, v.rule_id, v.number) = (r.workspace_id, r.id, r.published_version)
				WHERE r.workspace_id = $1 AND r.id = $2 AND r.enabled FOR UPDATE OF r`, d.workspace, d.id).Scan(&version, &at, &raw)
			if errors.Is(err, pgx.ErrNoRows) || err == nil && (at == nil || at.After(now)) {
				return nil // changed meanwhile, or another worker ran it
			} else if err != nil {
				return err
			}
			var def automation.Definition
			if err := json.Unmarshal(raw, &def); err != nil {
				return err
			}
			next, err := nextScheduled(def, now)
			if err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `UPDATE automation_rules SET next_run_at = $3, last_scheduled_at = $4 WHERE workspace_id = $1 AND id = $2`,
				d.workspace, d.id, next, at); err != nil {
				return err
			}
			return startRun(ctx, q, d.workspace, d.id, version, automation.Schedule, "schedule:"+at.UTC().Format(time.RFC3339), nil)
		}))
	}
	return errors.Join(errs...)
}

// Inbound webhook outcomes.
var (
	ErrAutomationWebhookSignature = errors.New("automation: webhook signature invalid")
	ErrAutomationWebhookMalformed = errors.New("automation: webhook malformed")
)

// HandleAutomationWebhook verifies a delivery to a webhook-triggered rule and starts a run
// once per delivery id. An issue key in the body is resolved only within the rule's project.
func (s *Service) HandleAutomationWebhook(ctx context.Context, workspace, rule uuid.UUID, h http.Header, body []byte) error {
	return db.InWorkspaceTx(ctx, s.pool, workspace, func(tx pgx.Tx) error {
		q := s.tenantTx(tx)
		var project uuid.UUID
		var sealed []byte
		var enabled bool
		var version *int32
		var trigger *string
		err := tx.QueryRow(ctx, `SELECT project_id, webhook_secret, enabled, published_version, trigger_type FROM automation_rules
			WHERE workspace_id = $1 AND id = $2`, workspace, rule).Scan(&project, &sealed, &enabled, &version, &trigger)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		} else if err != nil {
			return err
		}
		secret, err := s.ruleSecret(workspace, rule, sealed)
		if err != nil {
			return ErrAutomationWebhookSignature
		}
		delivery, ts := h.Get("X-Schoty-Delivery"), h.Get("X-Schoty-Timestamp")
		if !hmac.Equal([]byte(Signature(secret, "inbound", ts, delivery, body)), []byte(h.Get("X-Schoty-Signature"))) {
			return ErrAutomationWebhookSignature
		}
		sent, err := strconv.ParseInt(ts, 10, 64)
		if err != nil || time.Since(time.Unix(sent, 0)).Abs() > webhookSkew {
			return ErrAutomationWebhookSignature
		}
		if len(delivery) < 8 || len(delivery) > 100 {
			return ErrAutomationWebhookMalformed
		}
		var in struct {
			IssueKey string `json:"issueKey"`
		}
		if len(body) > 0 && json.Unmarshal(body, &in) != nil {
			return ErrAutomationWebhookMalformed
		}
		if !enabled || version == nil || trigger == nil || *trigger != automation.Webhook {
			return nil // acknowledged without effect
		}
		var issue *uuid.UUID
		if parts := issueKeyPattern.FindStringSubmatch(in.IssueKey); parts != nil {
			number, _ := strconv.ParseInt(parts[2], 10, 64)
			var id uuid.UUID
			err := tx.QueryRow(ctx, `SELECT a.issue_id FROM issue_aliases a JOIN issues i ON (i.workspace_id, i.id) = (a.workspace_id, a.issue_id)
				WHERE a.workspace_id = $1 AND a.prefix = $2 AND a.number = $3 AND i.project_id = $4 AND i.deleted_at IS NULL`,
				workspace, parts[1], number, project).Scan(&id)
			if err == nil {
				issue = &id
			} else if !errors.Is(err, pgx.ErrNoRows) {
				return err
			}
		}
		return startRun(ctx, q, workspace, rule, *version, automation.Webhook, "webhook:"+delivery, issue)
	})
}

// --- background jobs ---

type automationRunWorker struct {
	river.WorkerDefaults[automationRunArgs]
	s *Service
}

func (*automationRunWorker) Timeout(*river.Job[automationRunArgs]) time.Duration {
	return 2 * time.Minute
}

func (w *automationRunWorker) Work(ctx context.Context, job *river.Job[automationRunArgs]) error {
	return w.s.ExecuteAutomationRun(WithAutomationJob(ctx, job.ID), job.Args.Workspace, job.Args.Run, job.Attempt >= job.MaxAttempts)
}

type automationScheduleArgs struct{}

func (automationScheduleArgs) Kind() string { return "schoty_automation_schedule" }

type automationScheduleWorker struct {
	river.WorkerDefaults[automationScheduleArgs]
	s *Service
}

func (w *automationScheduleWorker) Work(ctx context.Context, _ *river.Job[automationScheduleArgs]) error {
	return w.s.RunDueAutomations(ctx, time.Now())
}

// RegisterAutomation adds the run worker and a one-minute schedule tick.
func (s *Service) RegisterAutomation(cfg *river.Config) {
	river.AddWorker(cfg.Workers, &automationRunWorker{s: s})
	river.AddWorker(cfg.Workers, &automationScheduleWorker{s: s})
	cfg.Queues[automationQueue] = river.QueueConfig{MaxWorkers: 4}
	cfg.PeriodicJobs = append(cfg.PeriodicJobs, river.NewPeriodicJob(river.PeriodicInterval(time.Minute), func() (river.JobArgs, *river.InsertOpts) {
		return automationScheduleArgs{}, &river.InsertOpts{Queue: automationQueue, MaxAttempts: 1, UniqueOpts: river.UniqueOpts{ByState: []rivertype.JobState{
			rivertype.JobStateAvailable, rivertype.JobStatePending, rivertype.JobStateRunning, rivertype.JobStateRetryable, rivertype.JobStateScheduled}}}
	}, &river.PeriodicJobOpts{RunOnStart: true}))
}

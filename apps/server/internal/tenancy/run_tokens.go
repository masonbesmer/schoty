package tenancy

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"schoty/internal/agentrun"
	"schoty/internal/api"
)

// RunWriteTools are the Schoty MCP tools that need the issues:write scope.
var RunWriteTools = []string{"create_issue", "update_issue", "transition_issue", "add_comment"}

// runTokenLifetime bounds a run token; the claim check ends it sooner.
const runTokenLifetime = 7 * 24 * time.Hour

// IssueRunToken issues a Schoty MCP token bound to the run's current claim (ADR 0078): it
// works only while that fence holds the run, in the run's project, for the Schoty tools the
// run's latest plan approval, which must be approved, grants (mcp__schoty__<tool>).
func (s *Service) IssueRunToken(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta, proof LeaseProof) (api.AgentRunToken, error) {
	var out api.AgentRunToken
	lost := false
	err := s.inAgentRun(ctx, actor, workspace, id, true, func(q *tenantTx, _ Workspace, r *agentRun) error {
		if err := checkLease(r, proof); err != nil {
			return err
		}
		// A lost access moves the run to cancel_requested; that change must commit.
		var err error
		if lost, err = agentAccessLost(ctx, q, actor, meta, workspace, r); err != nil || lost {
			return err
		}
		var state string
		var payload []byte
		var hash []byte
		err = q.tx.QueryRow(ctx, `SELECT state, payload, payload_hash FROM agent_approvals WHERE workspace_id = $1 AND run_id = $2 AND kind = 'plan'
			ORDER BY id DESC LIMIT 1`, workspace, id).Scan(&state, &payload, &hash)
		if errors.Is(err, pgx.ErrNoRows) || err == nil && state != "approved" {
			return ErrPlanNotApproved
		} else if err != nil {
			return err
		}
		var raw map[string]any
		if err := json.Unmarshal(payload, &raw); err != nil {
			return err
		}
		plan, err := agentrun.ParsePlan(raw)
		if err != nil {
			return ErrPlanNotApproved // stored before its names were checked: nobody was shown this plan
		}
		tools := []string{}
		for _, g := range plan.Grants {
			if name, ok := strings.CutPrefix(g.Tool, "mcp__schoty__"); ok {
				tools = append(tools, name)
			}
		}
		tools = slices.Compact(slices.Sorted(slices.Values(tools)))
		scopes := []string{ScopeIssuesRead, ScopeMCP}
		if slices.ContainsFunc(tools, func(t string) bool { return t == "*" || slices.Contains(RunWriteTools, t) }) {
			scopes = append(scopes, ScopeIssuesWrite)
		}
		raw32 := make([]byte, 32)
		_, _ = rand.Read(raw32)
		secret := TokenPrefix + base64.RawURLEncoding.EncodeToString(raw32)
		sum := sha256.Sum256([]byte(secret))
		var token uuid.UUID
		if err := q.tx.QueryRow(ctx, `INSERT INTO api_tokens (workspace_id, user_id, name, prefix, token_hash, scopes, expires_at, created_by, run_id, run_fence, run_tools, plan_hash)
			VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(secs => $7), $2, $8, $9, $10, $11) RETURNING id`,
			workspace, actor, "Agent run "+id.String(), secret[:len(TokenPrefix)+6], sum[:], scopes, runTokenLifetime.Seconds(),
			id, r.Fence, tools, hash).Scan(&token); err != nil {
			return err
		}
		out = api.AgentRunToken{Token: secret, Scopes: scopes, Tools: tools}
		return gitAudit(ctx, q, actor, meta, workspace, "api_token.created", "api_token", token,
			map[string]any{"owner": actor, "scopes": scopes, "agentRunId": id, "fence": r.Fence, "tools": tools, "planHash": hex.EncodeToString(hash)})
	})
	if err == nil && lost {
		err = ErrRunNotActive
	}
	return out, err
}

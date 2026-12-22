package tenancy

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"schoty/internal/api"
	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// Budgets (V4-2, ADR 0045). A budget caps spend (minor units of its currency) and/or
// tokens for the workspace, a project, a user or an agent (service identity), per
// calendar month (UTC) or in total. Every model call and agent run reserves an estimate
// against all applicable budgets in one transaction before it starts.

var (
	ErrBudgetExceeded = errors.New("budget: a budget would be exceeded")
	ErrBudgetExists   = errors.New("budget: a budget for this scope and period exists")
	ErrBudgetCurrency = errors.New("budget: the budget's currency differs from the provider's")
)

// BudgetExceededError names the budget that refused a reservation and the limit it would pass.
type BudgetExceededError struct {
	BudgetID      uuid.UUID
	Scope, Period string
	Tokens        bool // the token limit; else the cost limit
}

// BudgetCurrencyError names a money budget in another currency than what it would count.
type BudgetCurrencyError struct {
	Scope, Currency, Wanted string
}

func (e BudgetCurrencyError) Error() string {
	return fmt.Sprintf("budget: the %s budget is in %s, not %s", e.Scope, e.Currency, e.Wanted)
}

func (e BudgetCurrencyError) Is(target error) bool { return target == ErrBudgetCurrency }

func (e BudgetExceededError) Error() string {
	return fmt.Sprintf("budget: the %s budget %s would be exceeded", e.Scope, e.BudgetID)
}

func (e BudgetExceededError) Is(target error) bool { return target == ErrBudgetExceeded }

// Reservation subjects.
const (
	SubjectModelInvocation = "model_invocation"
	SubjectAgentRun        = "agent_run"
)

// BudgetScopes are the scopes a reservation counts against besides the workspace.
type BudgetScopes struct {
	Project, User, Agent *uuid.UUID
}

// maxSpend clamps spend sums; MaxAgentAmount caps each agent estimate, token count and
// cost (also a CHECK in migration 00034).
const (
	maxSpend       = "4611686018427387903"
	MaxAgentAmount = 1_000_000_000_000
)

// Estimate is what a reservation holds until it is settled.
type Estimate struct {
	Minor, Tokens int64
	Currency      string
}

// budgetSpend computes each budget's spend: settled actuals (estimates where the actual is
// unknown) and open estimates, in the period; money only in the budget's currency. Each
// scope is its own branch, gated on the budget's scope, so it can use its partial index.
// Sums are numeric and clamped to maxSpend (2^62-1), so adding a capped estimate cannot
// overflow.
var budgetSpend = `SELECT b.id, b.scope, b.scope_id, b.period, b.limit_minor, b.limit_tokens, b.currency, b.created_at, b.updated_at, b.version,
	LEAST(coalesce(s.minor, 0), ` + maxSpend + `)::bigint, LEAST(coalesce(s.tokens, 0), ` + maxSpend + `)::bigint, b.breached_at
	FROM ai_budgets b LEFT JOIN LATERAL (
		SELECT sum(CASE WHEN r.status = 'reserved' THEN r.estimate_minor ELSE coalesce(r.actual_minor, r.estimate_minor) END) FILTER (WHERE r.currency = b.currency) AS minor,
		       sum(CASE WHEN r.status = 'reserved' THEN r.estimate_tokens ELSE coalesce(r.actual_tokens, r.estimate_tokens) END) AS tokens
		FROM (` + spendBranch("workspace", "true") + ` UNION ALL ` + spendBranch("project", "r.project_id = b.scope_id") + ` UNION ALL ` +
	spendBranch("user", "r.user_id = b.scope_id") + ` UNION ALL ` + spendBranch("agent", "r.agent_id = b.scope_id") + `) r
	) s ON true`

func spendBranch(scope, match string) string {
	return `SELECT r.status, r.currency, r.estimate_minor, r.estimate_tokens, r.actual_minor, r.actual_tokens FROM ai_reservations r
		WHERE b.scope = '` + scope + `' AND r.workspace_id = b.workspace_id AND ` + match + ` AND r.status <> 'released'
		AND r.created_at >= CASE WHEN b.period = 'total' THEN '-infinity'::timestamptz ELSE date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' END`
}

func scanBudget(row pgx.CollectableRow) (api.Budget, error) {
	var b api.Budget
	err := row.Scan(&b.Id, &b.Scope, &b.ScopeId, &b.Period, &b.LimitMinor, &b.LimitTokens, &b.Currency, &b.CreatedAt, &b.UpdatedAt, &b.Version,
		&b.SpentMinor, &b.SpentTokens, &b.BreachedAt)
	return b, err
}

func getBudget(ctx context.Context, q pgx.Tx, workspace, id uuid.UUID) (api.Budget, error) {
	rows, err := q.Query(ctx, budgetSpend+` WHERE b.workspace_id = $1 AND b.id = $2`, workspace, id)
	if err != nil {
		return api.Budget{}, err
	}
	b, err := pgx.CollectExactlyOneRow(rows, scanBudget)
	if errors.Is(err, pgx.ErrNoRows) {
		err = ErrNotFound
	}
	return b, err
}

// Reserve holds est against every budget that applies to workspace and scopes. It locks the
// budgets in id order (so concurrent reservations serialize without deadlock) and refuses
// with BudgetExceededError if any limit would be passed, or ErrBudgetCurrency if a money
// limit is in another currency than a nonzero estimate, or, for an agent run, in another
// currency than the run's whatever its estimate: the agent reports cost in the run's
// currency only, so spend in another currency could never count. tx must be scoped to workspace.
func Reserve(ctx context.Context, tx pgx.Tx, workspace uuid.UUID, kind string, subject uuid.UUID, scopes BudgetScopes, est Estimate) (uuid.UUID, error) {
	rows, err := tx.Query(ctx, `SELECT id FROM ai_budgets b WHERE `+applicableBudgets+` ORDER BY id FOR UPDATE`, workspace, scopes.Project, scopes.User, scopes.Agent)
	if err != nil {
		return uuid.Nil, err
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
	if err != nil {
		return uuid.Nil, err
	}
	if len(ids) > 0 {
		// A new statement: it sees every reservation committed before the locks were granted.
		rows, err := tx.Query(ctx, budgetSpend+` WHERE b.workspace_id = $1 AND b.id = ANY($2) ORDER BY b.id`, workspace, ids)
		if err != nil {
			return uuid.Nil, err
		}
		budgets, err := pgx.CollectRows(rows, scanBudget)
		if err != nil {
			return uuid.Nil, err
		}
		for _, b := range budgets {
			if b.LimitMinor != nil && (est.Minor > 0 || kind == SubjectAgentRun) && b.Currency != est.Currency {
				return uuid.Nil, BudgetCurrencyError{Scope: string(b.Scope), Currency: b.Currency, Wanted: est.Currency}
			}
			money := b.LimitMinor != nil && b.SpentMinor+est.Minor > *b.LimitMinor
			if money || (b.LimitTokens != nil && b.SpentTokens+est.Tokens > *b.LimitTokens) {
				return uuid.Nil, BudgetExceededError{BudgetID: b.Id, Scope: string(b.Scope), Period: string(b.Period), Tokens: !money}
			}
		}
	}
	var id uuid.UUID
	err = tx.QueryRow(ctx, `INSERT INTO ai_reservations (workspace_id, subject_kind, subject_id, project_id, user_id, agent_id, currency, estimate_minor, estimate_tokens)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`, workspace, kind, subject, scopes.Project, scopes.User, scopes.Agent, est.Currency,
		est.Minor, est.Tokens).Scan(&id)
	return id, err
}

// applicableBudgets selects the budgets ($1 workspace) that apply to a project ($2), user ($3)
// and agent ($4).
const applicableBudgets = `b.workspace_id = $1 AND (b.scope = 'workspace' OR (b.scope = 'project' AND b.scope_id = $2)
	OR (b.scope = 'user' AND b.scope_id = $3) OR (b.scope = 'agent' AND b.scope_id = $4))`

// Settle records actual usage on an open reservation; nil means unknown (it then keeps
// counting its estimate), never zero. An actual above the estimate that pushes an
// applicable budget over a limit is recorded as a breach (breached_at and an audit event).
func Settle(ctx context.Context, tx pgx.Tx, workspace, reservation uuid.UUID, actualMinor, actualTokens *int64) error {
	var est Estimate
	var scopes BudgetScopes
	err := tx.QueryRow(ctx, `UPDATE ai_reservations SET status = 'settled', actual_minor = $3, actual_tokens = $4, settled_at = now()
		WHERE workspace_id = $1 AND id = $2 AND status = 'reserved' RETURNING estimate_minor, estimate_tokens, currency, project_id, user_id, agent_id`,
		workspace, reservation, actualMinor, actualTokens).Scan(&est.Minor, &est.Tokens, &est.Currency, &scopes.Project, &scopes.User, &scopes.Agent)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNotFound
	} else if err != nil {
		return err
	}
	var extraMinor, extraTokens int64
	if actualMinor != nil {
		extraMinor = max(*actualMinor-est.Minor, 0)
	}
	if actualTokens != nil {
		extraTokens = max(*actualTokens-est.Tokens, 0)
	}
	if extraMinor == 0 && extraTokens == 0 {
		return nil
	}
	rows, err := tx.Query(ctx, budgetSpend+` WHERE `+applicableBudgets, workspace, scopes.Project, scopes.User, scopes.Agent)
	if err != nil {
		return err
	}
	budgets, err := pgx.CollectRows(rows, scanBudget)
	if err != nil {
		return err
	}
	for _, b := range budgets {
		extra := extraMinor
		if b.Currency != est.Currency {
			extra = 0
		}
		// Breached by this settlement: over the limit now, within it before.
		money := b.LimitMinor != nil && b.SpentMinor > *b.LimitMinor && b.SpentMinor-extra <= *b.LimitMinor
		tokens := b.LimitTokens != nil && b.SpentTokens > *b.LimitTokens && b.SpentTokens-extraTokens <= *b.LimitTokens
		if !money && !tokens {
			continue
		}
		if _, err := tx.Exec(ctx, `UPDATE ai_budgets SET breached_at = now() WHERE workspace_id = $1 AND id = $2`, workspace, b.Id); err != nil {
			return err
		}
		details, _ := json.Marshal(map[string]any{"reservation": reservation, "spent_minor": b.SpentMinor, "limit_minor": b.LimitMinor,
			"spent_tokens": b.SpentTokens, "limit_tokens": b.LimitTokens, "currency": b.Currency})
		target, resource := b.Id.String(), "budget"
		if err := sqlcdb.New(tx).InsertAudit(ctx, sqlcdb.InsertAuditParams{WorkspaceID: &workspace, Action: "budget.breached", TargetType: &resource,
			TargetID: &target, Details: details}); err != nil {
			return err
		}
	}
	return nil
}

// growReservation raises an open reservation's estimate to cover the usage reported so far
// (minor nil: unknown cost, which leaves the money estimate as it is) and returns the
// applicable budgets whose measured spend is now over a limit. Usage without a cost is
// recorded as cost unknown and never breaches a money limit (ADR 0141). A finished
// reservation is left alone.
func growReservation(ctx context.Context, tx pgx.Tx, workspace, reservation uuid.UUID, minor *int64, tokens int64) ([]api.Budget, error) {
	var scopes BudgetScopes
	err := tx.QueryRow(ctx, `UPDATE ai_reservations SET estimate_minor = GREATEST(estimate_minor, coalesce($3, 0)), estimate_tokens = GREATEST(estimate_tokens, $4)
		WHERE workspace_id = $1 AND id = $2 AND status = 'reserved' RETURNING project_id, user_id, agent_id`, workspace, reservation, minor, tokens).
		Scan(&scopes.Project, &scopes.User, &scopes.Agent)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	} else if err != nil {
		return nil, err
	}
	rows, err := tx.Query(ctx, budgetSpend+` WHERE `+applicableBudgets+` ORDER BY b.id`, workspace, scopes.Project, scopes.User, scopes.Agent)
	if err != nil {
		return nil, err
	}
	budgets, err := pgx.CollectRows(rows, scanBudget)
	if err != nil {
		return nil, err
	}
	var over []api.Budget
	for _, b := range budgets {
		if b.LimitMinor != nil && b.SpentMinor > *b.LimitMinor || b.LimitTokens != nil && b.SpentTokens > *b.LimitTokens {
			over = append(over, b)
		}
	}
	return over, nil
}

// Release frees an open reservation that used nothing.
func Release(ctx context.Context, tx pgx.Tx, workspace, reservation uuid.UUID) error {
	tag, err := tx.Exec(ctx, `UPDATE ai_reservations SET status = 'released', settled_at = now()
		WHERE workspace_id = $1 AND id = $2 AND status = 'reserved'`, workspace, reservation)
	if err == nil && tag.RowsAffected() == 0 {
		err = ErrNotFound
	}
	return err
}

func validLimits(in api.BudgetLimits) error {
	if in.LimitMinor == nil && in.LimitTokens == nil {
		return IssueFieldError{Field: "limitMinor", Code: "required"}
	}
	if in.LimitMinor != nil && *in.LimitMinor < 0 {
		return IssueFieldError{Field: "limitMinor", Code: "out_of_range"}
	}
	if in.LimitTokens != nil && *in.LimitTokens < 0 {
		return IssueFieldError{Field: "limitTokens", Code: "out_of_range"}
	}
	if !currencyPattern.MatchString(in.Currency) {
		return IssueFieldError{Field: "currency", Code: "invalid"}
	}
	return nil
}

func (s *Service) ListBudgets(ctx context.Context, actor, workspace uuid.UUID) ([]api.Budget, error) {
	out := []api.Budget{}
	err := s.inManagedWorkspace(ctx, actor, workspace, false, func(q *tenantTx, _ Workspace) error {
		rows, err := q.tx.Query(ctx, budgetSpend+` WHERE b.workspace_id = $1 ORDER BY b.scope, b.scope_id NULLS FIRST, b.period LIMIT 500`, workspace)
		if err != nil {
			return err
		}
		out, err = pgx.CollectRows(rows, scanBudget)
		return err
	})
	return out, err
}

func (s *Service) CreateBudget(ctx context.Context, actor, workspace uuid.UUID, meta AuditMeta, in api.BudgetInput) (api.Budget, error) {
	var out api.Budget
	if err := validLimits(api.BudgetLimits{LimitMinor: in.LimitMinor, LimitTokens: in.LimitTokens, Currency: in.Currency}); err != nil {
		return out, err
	}
	if in.Period != api.BudgetInputPeriodMonthly && in.Period != api.BudgetInputPeriodTotal {
		return out, IssueFieldError{Field: "period", Code: "invalid"}
	}
	err := s.inManagedWorkspace(ctx, actor, workspace, true, func(q *tenantTx, _ Workspace) error {
		var target string
		switch in.Scope {
		case api.BudgetScopeWorkspace:
			if in.ScopeId != nil {
				return IssueFieldError{Field: "scopeId", Code: "not_allowed"}
			}
		case api.BudgetScopeProject:
			target = `SELECT EXISTS (SELECT 1 FROM projects WHERE workspace_id = $1 AND id = $2)`
		case api.BudgetScopeUser:
			target = `SELECT EXISTS (SELECT 1 FROM workspace_memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = $1 AND m.user_id = $2 AND u.kind = 'person')`
		case api.BudgetScopeAgent:
			target = `SELECT EXISTS (SELECT 1 FROM service_identities WHERE workspace_id = $1 AND user_id = $2)`
		default:
			return IssueFieldError{Field: "scope", Code: "invalid"}
		}
		if target != "" {
			var ok bool
			if in.ScopeId == nil {
				return IssueFieldError{Field: "scopeId", Code: "required"}
			}
			if err := q.tx.QueryRow(ctx, target, workspace, *in.ScopeId).Scan(&ok); err != nil {
				return err
			}
			if !ok {
				return IssueFieldError{Field: "scopeId", Code: "not_found"}
			}
		}
		var id uuid.UUID
		err := q.tx.QueryRow(ctx, `INSERT INTO ai_budgets (workspace_id, scope, scope_id, period, limit_minor, limit_tokens, currency, created_by)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`, workspace, in.Scope, in.ScopeId, in.Period, in.LimitMinor, in.LimitTokens, in.Currency, actor).Scan(&id)
		var pg *pgconn.PgError
		if errors.As(err, &pg) && pg.Code == "23505" {
			return ErrBudgetExists
		} else if err != nil {
			return err
		}
		if err := gitAudit(ctx, q, actor, meta, workspace, "budget.created", "budget", id, map[string]any{"scope": in.Scope, "scope_id": in.ScopeId,
			"period": in.Period, "limit_minor": in.LimitMinor, "limit_tokens": in.LimitTokens, "currency": in.Currency}); err != nil {
			return err
		}
		out, err = getBudget(ctx, q.tx, workspace, id)
		return err
	})
	return out, err
}

func (s *Service) UpdateBudget(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta, tag *string, in api.BudgetLimits) (api.Budget, error) {
	var out api.Budget
	if err := validLimits(in); err != nil {
		return out, err
	}
	err := s.inManagedWorkspace(ctx, actor, workspace, true, func(q *tenantTx, _ Workspace) error {
		var version int64
		var currency string
		if err := q.tx.QueryRow(ctx, `SELECT version, currency FROM ai_budgets WHERE workspace_id = $1 AND id = $2 FOR UPDATE`, workspace, id).Scan(&version, &currency); errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		} else if err != nil {
			return err
		}
		if err := checkVersion(tag, version); err != nil {
			return err
		}
		if in.Currency != currency {
			return IssueFieldError{Field: "currency", Code: "immutable"} // past spend is in the original currency
		}
		if _, err := q.tx.Exec(ctx, `UPDATE ai_budgets SET limit_minor = $3, limit_tokens = $4, updated_at = now(), version = version + 1
			WHERE workspace_id = $1 AND id = $2`, workspace, id, in.LimitMinor, in.LimitTokens); err != nil {
			return err
		}
		if err := gitAudit(ctx, q, actor, meta, workspace, "budget.updated", "budget", id,
			map[string]any{"limit_minor": in.LimitMinor, "limit_tokens": in.LimitTokens}); err != nil {
			return err
		}
		var err error
		out, err = getBudget(ctx, q.tx, workspace, id)
		return err
	})
	return out, err
}

func (s *Service) DeleteBudget(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta, tag *string) error {
	return s.inManagedWorkspace(ctx, actor, workspace, true, func(q *tenantTx, _ Workspace) error {
		var version int64
		if err := q.tx.QueryRow(ctx, `SELECT version FROM ai_budgets WHERE workspace_id = $1 AND id = $2 FOR UPDATE`, workspace, id).Scan(&version); errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		} else if err != nil {
			return err
		}
		if err := checkVersion(tag, version); err != nil {
			return err
		}
		if _, err := q.tx.Exec(ctx, `DELETE FROM ai_budgets WHERE workspace_id = $1 AND id = $2`, workspace, id); err != nil {
			return err
		}
		return gitAudit(ctx, q, actor, meta, workspace, "budget.deleted", "budget", id, nil)
	})
}

package tenancy

import (
	"context"
	"errors"
	"fmt"

	"schoty/internal/api"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// Budgets (V4-2, ADR 0045). A budget caps spend (minor units of its currency) and/or
// tokens for the organization, a project, a user or an agent (service identity), per
// calendar month (UTC) or in total. Every model call and agent run reserves an estimate
// against all applicable budgets in one transaction before it starts.

var (
	ErrBudgetExceeded = errors.New("budget: a budget would be exceeded")
	ErrBudgetExists   = errors.New("budget: a budget for this scope and period exists")
	ErrBudgetCurrency = errors.New("budget: the budget's currency differs from the provider's")
)

// BudgetExceededError names the budget that refused a reservation.
type BudgetExceededError struct {
	BudgetID uuid.UUID
	Scope    string
}

func (e BudgetExceededError) Error() string {
	return fmt.Sprintf("budget: the %s budget %s would be exceeded", e.Scope, e.BudgetID)
}

func (e BudgetExceededError) Is(target error) bool { return target == ErrBudgetExceeded }

// Reservation subjects.
const (
	SubjectModelInvocation = "model_invocation"
	SubjectAgentRun        = "agent_run"
)

// BudgetScopes are the scopes a reservation counts against besides the organization.
type BudgetScopes struct {
	Project, User, Agent *uuid.UUID
}

// Estimate is what a reservation holds until it is settled.
type Estimate struct {
	Minor, Tokens int64
	Currency      string
}

// budgetSpend computes each budget's spend: settled actuals (estimates where the actual is
// unknown) and open estimates, in the period; money only in the budget's currency.
const budgetSpend = `SELECT b.id, b.scope, b.scope_id, b.period, b.limit_minor, b.limit_tokens, b.currency, b.created_at, b.updated_at, b.version,
	coalesce(s.minor, 0)::bigint, coalesce(s.tokens, 0)::bigint
	FROM ai_budgets b LEFT JOIN LATERAL (
		SELECT sum(CASE WHEN r.status = 'reserved' THEN r.estimate_minor ELSE coalesce(r.actual_minor, r.estimate_minor) END) FILTER (WHERE r.currency = b.currency) AS minor,
		       sum(CASE WHEN r.status = 'reserved' THEN r.estimate_tokens ELSE coalesce(r.actual_tokens, r.estimate_tokens) END) AS tokens
		FROM ai_reservations r
		WHERE r.org_id = b.org_id AND r.status <> 'released'
		  AND (b.period = 'total' OR r.created_at >= date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
		  AND CASE b.scope WHEN 'org' THEN true WHEN 'project' THEN r.project_id = b.scope_id
		                   WHEN 'user' THEN r.user_id = b.scope_id ELSE r.agent_id = b.scope_id END
	) s ON true`

func scanBudget(row pgx.CollectableRow) (api.Budget, error) {
	var b api.Budget
	err := row.Scan(&b.Id, &b.Scope, &b.ScopeId, &b.Period, &b.LimitMinor, &b.LimitTokens, &b.Currency, &b.CreatedAt, &b.UpdatedAt, &b.Version,
		&b.SpentMinor, &b.SpentTokens)
	return b, err
}

func getBudget(ctx context.Context, q pgx.Tx, org, id uuid.UUID) (api.Budget, error) {
	rows, err := q.Query(ctx, budgetSpend+` WHERE b.org_id = $1 AND b.id = $2`, org, id)
	if err != nil {
		return api.Budget{}, err
	}
	b, err := pgx.CollectExactlyOneRow(rows, scanBudget)
	if errors.Is(err, pgx.ErrNoRows) {
		err = ErrNotFound
	}
	return b, err
}

// Reserve holds est against every budget that applies to org and scopes. It locks the
// budgets in id order (so concurrent reservations serialize without deadlock) and refuses
// with BudgetExceededError if any limit would be passed, or ErrBudgetCurrency if a money
// limit is in another currency than a nonzero estimate. tx must be scoped to org.
func Reserve(ctx context.Context, tx pgx.Tx, org uuid.UUID, kind string, subject uuid.UUID, scopes BudgetScopes, est Estimate) (uuid.UUID, error) {
	rows, err := tx.Query(ctx, `SELECT id FROM ai_budgets WHERE org_id = $1 AND (scope = 'org' OR (scope = 'project' AND scope_id = $2)
		OR (scope = 'user' AND scope_id = $3) OR (scope = 'agent' AND scope_id = $4)) ORDER BY id FOR UPDATE`, org, scopes.Project, scopes.User, scopes.Agent)
	if err != nil {
		return uuid.Nil, err
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
	if err != nil {
		return uuid.Nil, err
	}
	if len(ids) > 0 {
		// A new statement: it sees every reservation committed before the locks were granted.
		rows, err := tx.Query(ctx, budgetSpend+` WHERE b.org_id = $1 AND b.id = ANY($2) ORDER BY b.id`, org, ids)
		if err != nil {
			return uuid.Nil, err
		}
		budgets, err := pgx.CollectRows(rows, scanBudget)
		if err != nil {
			return uuid.Nil, err
		}
		for _, b := range budgets {
			if b.LimitMinor != nil && est.Minor > 0 && b.Currency != est.Currency {
				return uuid.Nil, ErrBudgetCurrency
			}
			if (b.LimitMinor != nil && b.SpentMinor+est.Minor > *b.LimitMinor) || (b.LimitTokens != nil && b.SpentTokens+est.Tokens > *b.LimitTokens) {
				return uuid.Nil, BudgetExceededError{BudgetID: b.Id, Scope: string(b.Scope)}
			}
		}
	}
	var id uuid.UUID
	err = tx.QueryRow(ctx, `INSERT INTO ai_reservations (org_id, subject_kind, subject_id, project_id, user_id, agent_id, currency, estimate_minor, estimate_tokens)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`, org, kind, subject, scopes.Project, scopes.User, scopes.Agent, est.Currency,
		est.Minor, est.Tokens).Scan(&id)
	return id, err
}

// Settle records actual usage on an open reservation; nil means unknown (it then keeps
// counting its estimate), never zero.
func Settle(ctx context.Context, tx pgx.Tx, org, reservation uuid.UUID, actualMinor, actualTokens *int64) error {
	return closeReservation(ctx, tx, org, reservation, "settled", actualMinor, actualTokens)
}

// Release frees an open reservation that used nothing.
func Release(ctx context.Context, tx pgx.Tx, org, reservation uuid.UUID) error {
	return closeReservation(ctx, tx, org, reservation, "released", nil, nil)
}

func closeReservation(ctx context.Context, tx pgx.Tx, org, id uuid.UUID, status string, minor, tokens *int64) error {
	tag, err := tx.Exec(ctx, `UPDATE ai_reservations SET status = $3, actual_minor = $4, actual_tokens = $5, settled_at = now()
		WHERE org_id = $1 AND id = $2 AND status = 'reserved'`, org, id, status, minor, tokens)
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

func (s *Service) ListBudgets(ctx context.Context, actor, org uuid.UUID) ([]api.Budget, error) {
	out := []api.Budget{}
	err := s.inManagedOrganization(ctx, actor, org, false, func(q *tenantTx, _ Organization) error {
		rows, err := q.tx.Query(ctx, budgetSpend+` WHERE b.org_id = $1 ORDER BY b.scope, b.scope_id NULLS FIRST, b.period LIMIT 500`, org)
		if err != nil {
			return err
		}
		out, err = pgx.CollectRows(rows, scanBudget)
		return err
	})
	return out, err
}

func (s *Service) CreateBudget(ctx context.Context, actor, org uuid.UUID, meta AuditMeta, in api.BudgetInput) (api.Budget, error) {
	var out api.Budget
	if err := validLimits(api.BudgetLimits{LimitMinor: in.LimitMinor, LimitTokens: in.LimitTokens, Currency: in.Currency}); err != nil {
		return out, err
	}
	if in.Period != api.BudgetInputPeriodMonthly && in.Period != api.BudgetInputPeriodTotal {
		return out, IssueFieldError{Field: "period", Code: "invalid"}
	}
	err := s.inManagedOrganization(ctx, actor, org, true, func(q *tenantTx, _ Organization) error {
		var target string
		switch in.Scope {
		case api.BudgetScopeOrg:
			if in.ScopeId != nil {
				return IssueFieldError{Field: "scopeId", Code: "not_allowed"}
			}
		case api.BudgetScopeProject:
			target = `SELECT EXISTS (SELECT 1 FROM projects WHERE org_id = $1 AND id = $2)`
		case api.BudgetScopeUser:
			target = `SELECT EXISTS (SELECT 1 FROM org_memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = $1 AND m.user_id = $2 AND u.kind = 'person')`
		case api.BudgetScopeAgent:
			target = `SELECT EXISTS (SELECT 1 FROM service_identities WHERE org_id = $1 AND user_id = $2)`
		default:
			return IssueFieldError{Field: "scope", Code: "invalid"}
		}
		if target != "" {
			var ok bool
			if in.ScopeId == nil {
				return IssueFieldError{Field: "scopeId", Code: "required"}
			}
			if err := q.tx.QueryRow(ctx, target, org, *in.ScopeId).Scan(&ok); err != nil {
				return err
			}
			if !ok {
				return IssueFieldError{Field: "scopeId", Code: "not_found"}
			}
		}
		var id uuid.UUID
		err := q.tx.QueryRow(ctx, `INSERT INTO ai_budgets (org_id, scope, scope_id, period, limit_minor, limit_tokens, currency, created_by)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`, org, in.Scope, in.ScopeId, in.Period, in.LimitMinor, in.LimitTokens, in.Currency, actor).Scan(&id)
		var pg *pgconn.PgError
		if errors.As(err, &pg) && pg.Code == "23505" {
			return ErrBudgetExists
		} else if err != nil {
			return err
		}
		if err := gitAudit(ctx, q, actor, meta, org, "budget.created", "budget", id, map[string]any{"scope": in.Scope, "scope_id": in.ScopeId,
			"period": in.Period, "limit_minor": in.LimitMinor, "limit_tokens": in.LimitTokens, "currency": in.Currency}); err != nil {
			return err
		}
		out, err = getBudget(ctx, q.tx, org, id)
		return err
	})
	return out, err
}

func (s *Service) UpdateBudget(ctx context.Context, actor, org, id uuid.UUID, meta AuditMeta, tag *string, in api.BudgetLimits) (api.Budget, error) {
	var out api.Budget
	if err := validLimits(in); err != nil {
		return out, err
	}
	err := s.inManagedOrganization(ctx, actor, org, true, func(q *tenantTx, _ Organization) error {
		var version int64
		if err := q.tx.QueryRow(ctx, `SELECT version FROM ai_budgets WHERE org_id = $1 AND id = $2 FOR UPDATE`, org, id).Scan(&version); errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		} else if err != nil {
			return err
		}
		if err := checkVersion(tag, version); err != nil {
			return err
		}
		if _, err := q.tx.Exec(ctx, `UPDATE ai_budgets SET limit_minor = $3, limit_tokens = $4, currency = $5, updated_at = now(), version = version + 1
			WHERE org_id = $1 AND id = $2`, org, id, in.LimitMinor, in.LimitTokens, in.Currency); err != nil {
			return err
		}
		if err := gitAudit(ctx, q, actor, meta, org, "budget.updated", "budget", id,
			map[string]any{"limit_minor": in.LimitMinor, "limit_tokens": in.LimitTokens, "currency": in.Currency}); err != nil {
			return err
		}
		var err error
		out, err = getBudget(ctx, q.tx, org, id)
		return err
	})
	return out, err
}

func (s *Service) DeleteBudget(ctx context.Context, actor, org, id uuid.UUID, meta AuditMeta, tag *string) error {
	return s.inManagedOrganization(ctx, actor, org, true, func(q *tenantTx, _ Organization) error {
		var version int64
		if err := q.tx.QueryRow(ctx, `SELECT version FROM ai_budgets WHERE org_id = $1 AND id = $2 FOR UPDATE`, org, id).Scan(&version); errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		} else if err != nil {
			return err
		}
		if err := checkVersion(tag, version); err != nil {
			return err
		}
		if _, err := q.tx.Exec(ctx, `DELETE FROM ai_budgets WHERE org_id = $1 AND id = $2`, org, id); err != nil {
			return err
		}
		return gitAudit(ctx, q, actor, meta, org, "budget.deleted", "budget", id, nil)
	})
}

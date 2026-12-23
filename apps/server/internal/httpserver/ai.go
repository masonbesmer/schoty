package httpserver

import (
	"context"
	"errors"

	"schoty/internal/ai"
	"schoty/internal/api"
	"schoty/internal/identity"
	"schoty/internal/tenancy"

	"github.com/google/uuid"
)

// aiCall runs fn for a signed-in principal (recently authenticated when recent is set)
// and maps model provider, budget and assist errors (V4-2, ADR 0045).
func aiCall[T any](h *handlers, ctx context.Context, recent bool, fn func(uuid.UUID) (T, error), fail func(int, api.Problem) T) (T, error) {
	signed := h.signedIn
	if recent {
		signed = h.recentlySignedIn
	}
	p, pr, code := signed(ctx)
	if pr != nil {
		return fail(code, *pr), nil
	}
	out, err := fn(p.UserID)
	if err == nil {
		return out, nil
	}
	var exceeded tenancy.BudgetExceededError
	var currency tenancy.BudgetCurrencyError
	switch {
	case errors.As(err, &exceeded):
		pb := h.prob(ctx, 402, "budget_exceeded", budgetExceeded(exceeded, "request"))
		pb.BudgetId = &exceeded.BudgetID
		return fail(402, pb), nil
	case errors.Is(err, identity.ErrRecentAuthRequired):
		code, pb := h.tenancyProblem(ctx, err)
		return fail(code, pb), nil
	case errors.As(err, &currency):
		return fail(409, h.prob(ctx, 409, "budget_currency_mismatch", "This provider's prices are in "+currency.Wanted+", but "+budgetOwner[currency.Scope]+" budget is in "+currency.Currency+
			". A workspace admin can put both in one currency in Settings › Budgets.")), nil
	case errors.Is(err, tenancy.ErrBudgetExists):
		return fail(409, h.prob(ctx, 409, "budget_exists", "A budget for this scope and period exists.")), nil
	case errors.Is(err, tenancy.ErrAIUnavailable):
		return fail(409, h.prob(ctx, 409, "ai_unavailable", "Model providers are not configured on this server.")), nil
	case errors.Is(err, tenancy.ErrProviderExists):
		return fail(409, h.prob(ctx, 409, "provider_exists", "A provider with this name exists.")), nil
	case errors.Is(err, tenancy.ErrProviderDisabled):
		return fail(409, h.prob(ctx, 409, "provider_disabled", "This provider is disabled.")), nil
	case errors.Is(err, tenancy.ErrAIRateLimited):
		retryAfterMinute(ctx)
		return fail(429, h.prob(ctx, 429, "rate_limited", "Too many AI requests. Try again in a minute.")), nil
	case errors.Is(err, ai.ErrAuth):
		return fail(502, h.prob(ctx, 502, "provider_auth", "The provider rejected the API key.")), nil
	case errors.Is(err, ai.ErrRateLimited):
		return fail(503, h.prob(ctx, 503, "provider_rate_limited", "The provider is rate limiting requests. Try again later.")), nil
	case errors.Is(err, ai.ErrUnavailable):
		return fail(503, h.prob(ctx, 503, "provider_unavailable", "The provider could not be reached or timed out.")), nil
	case errors.Is(err, ai.ErrInvalidResponse):
		return fail(502, h.prob(ctx, 502, "provider_invalid_response", "The provider's response could not be used.")), nil
	case errors.Is(err, ai.ErrRequest):
		return fail(502, h.prob(ctx, 502, "provider_request_refused", "The provider refused the request. Check the model name and base URL.")), nil
	}
	if code, pb := h.fieldsProblem(ctx, err, "Check the fields."); code != 0 {
		return fail(code, pb), nil
	}
	var zero T
	return zero, err
}

func (h *handlers) ListModelProviders(ctx context.Context, req api.ListModelProvidersRequestObject) (api.ListModelProvidersResponseObject, error) {
	return aiCall(h, ctx, false, func(user uuid.UUID) (api.ListModelProvidersResponseObject, error) {
		items, err := h.tenancy.ListModelProviders(ctx, user, req.Workspace)
		return api.ListModelProviders200JSONResponse{Items: items}, err
	}, func(c int, pb api.Problem) api.ListModelProvidersResponseObject {
		return api.ListModelProvidersdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) CreateModelProvider(ctx context.Context, req api.CreateModelProviderRequestObject) (api.CreateModelProviderResponseObject, error) {
	return aiCall(h, ctx, true, func(user uuid.UUID) (api.CreateModelProviderResponseObject, error) {
		v, err := h.tenancy.CreateModelProvider(ctx, user, req.Workspace, tenancyMeta(ctx), *req.Body)
		return api.CreateModelProvider201JSONResponse{Body: v, Headers: api.CreateModelProvider201ResponseHeaders{ETag: versionTag(v.Version)}}, err
	}, func(c int, pb api.Problem) api.CreateModelProviderResponseObject {
		return api.CreateModelProviderdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) UpdateModelProvider(ctx context.Context, req api.UpdateModelProviderRequestObject) (api.UpdateModelProviderResponseObject, error) {
	// A new endpoint or key decides where issue data and the key go: confirm the password.
	recent := req.Body.BaseUrl != nil || req.Body.ApiKey != nil
	return aiCall(h, ctx, recent, func(user uuid.UUID) (api.UpdateModelProviderResponseObject, error) {
		// Sending more fields, or turning the provider on or off, also needs a recent password.
		p, _ := principalFrom(ctx)
		v, err := h.tenancy.UpdateModelProvider(ctx, user, req.Workspace, req.Provider, tenancyMeta(ctx), req.Params.IfMatch, *req.Body,
			func() error { return h.Identity.RequireRecentAuth(p) })
		return api.UpdateModelProvider200JSONResponse{Body: v, Headers: api.UpdateModelProvider200ResponseHeaders{ETag: versionTag(v.Version)}}, err
	}, func(c int, pb api.Problem) api.UpdateModelProviderResponseObject {
		return api.UpdateModelProviderdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) DeleteModelProvider(ctx context.Context, req api.DeleteModelProviderRequestObject) (api.DeleteModelProviderResponseObject, error) {
	return aiCall(h, ctx, true, func(user uuid.UUID) (api.DeleteModelProviderResponseObject, error) {
		return api.DeleteModelProvider204Response{}, h.tenancy.DeleteModelProvider(ctx, user, req.Workspace, req.Provider, tenancyMeta(ctx), req.Params.IfMatch)
	}, func(c int, pb api.Problem) api.DeleteModelProviderResponseObject {
		return api.DeleteModelProviderdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) ListAssistProviders(ctx context.Context, req api.ListAssistProvidersRequestObject) (api.ListAssistProvidersResponseObject, error) {
	return aiCall(h, ctx, false, func(user uuid.UUID) (api.ListAssistProvidersResponseObject, error) {
		items, err := h.tenancy.ListAssistProviders(ctx, user, req.Workspace)
		return api.ListAssistProviders200JSONResponse{Items: items}, err
	}, func(c int, pb api.Problem) api.ListAssistProvidersResponseObject {
		return api.ListAssistProvidersdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) ListBudgets(ctx context.Context, req api.ListBudgetsRequestObject) (api.ListBudgetsResponseObject, error) {
	return aiCall(h, ctx, false, func(user uuid.UUID) (api.ListBudgetsResponseObject, error) {
		items, err := h.tenancy.ListBudgets(ctx, user, req.Workspace)
		return api.ListBudgets200JSONResponse{Items: items}, err
	}, func(c int, pb api.Problem) api.ListBudgetsResponseObject {
		return api.ListBudgetsdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) CreateBudget(ctx context.Context, req api.CreateBudgetRequestObject) (api.CreateBudgetResponseObject, error) {
	return aiCall(h, ctx, true, func(user uuid.UUID) (api.CreateBudgetResponseObject, error) {
		v, err := h.tenancy.CreateBudget(ctx, user, req.Workspace, tenancyMeta(ctx), *req.Body)
		return api.CreateBudget201JSONResponse{Body: v, Headers: api.CreateBudget201ResponseHeaders{ETag: versionTag(v.Version)}}, err
	}, func(c int, pb api.Problem) api.CreateBudgetResponseObject {
		return api.CreateBudgetdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) UpdateBudget(ctx context.Context, req api.UpdateBudgetRequestObject) (api.UpdateBudgetResponseObject, error) {
	return aiCall(h, ctx, true, func(user uuid.UUID) (api.UpdateBudgetResponseObject, error) {
		v, err := h.tenancy.UpdateBudget(ctx, user, req.Workspace, req.Budget, tenancyMeta(ctx), req.Params.IfMatch, *req.Body)
		return api.UpdateBudget200JSONResponse{Body: v, Headers: api.UpdateBudget200ResponseHeaders{ETag: versionTag(v.Version)}}, err
	}, func(c int, pb api.Problem) api.UpdateBudgetResponseObject {
		return api.UpdateBudgetdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) DeleteBudget(ctx context.Context, req api.DeleteBudgetRequestObject) (api.DeleteBudgetResponseObject, error) {
	return aiCall(h, ctx, true, func(user uuid.UUID) (api.DeleteBudgetResponseObject, error) {
		return api.DeleteBudget204Response{}, h.tenancy.DeleteBudget(ctx, user, req.Workspace, req.Budget, tenancyMeta(ctx), req.Params.IfMatch)
	}, func(c int, pb api.Problem) api.DeleteBudgetResponseObject {
		return api.DeleteBudgetdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) SummarizeIssue(ctx context.Context, req api.SummarizeIssueRequestObject) (api.SummarizeIssueResponseObject, error) {
	return aiCall(h, ctx, false, func(user uuid.UUID) (api.SummarizeIssueResponseObject, error) {
		r, err := h.tenancy.Assist(ctx, user, req.Workspace, req.Issue, ai.PurposeSummary, req.Body.ProviderId, req.Body.Fields)
		return api.SummarizeIssue200JSONResponse{Summary: r.Summary, Usage: r.Usage}, err
	}, func(c int, pb api.Problem) api.SummarizeIssueResponseObject {
		return api.SummarizeIssuedefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) SuggestSubtasks(ctx context.Context, req api.SuggestSubtasksRequestObject) (api.SuggestSubtasksResponseObject, error) {
	return aiCall(h, ctx, false, func(user uuid.UUID) (api.SuggestSubtasksResponseObject, error) {
		r, err := h.tenancy.Assist(ctx, user, req.Workspace, req.Issue, ai.PurposeSubtasks, req.Body.ProviderId, req.Body.Fields)
		return api.SuggestSubtasks200JSONResponse{Subtasks: r.Subtasks, Usage: r.Usage}, err
	}, func(c int, pb api.Problem) api.SuggestSubtasksResponseObject {
		return api.SuggestSubtasksdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

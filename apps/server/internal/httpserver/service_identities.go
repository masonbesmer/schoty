package httpserver

import (
	"context"
	"errors"

	"schoty/internal/api"
	"schoty/internal/tenancy"

	"github.com/google/uuid"
)

// tokenCall runs fn for a signed-in principal (recently authenticated when recent is set)
// and maps errors; subject names what a refused field belongs to.
func tokenCall[T any](h *handlers, ctx context.Context, subject string, recent bool, fn func(uuid.UUID) (T, error), fail func(int, api.Problem) T) (T, error) {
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
	if errors.Is(err, tenancy.ErrServiceIdentityDisabled) {
		return fail(409, h.prob(ctx, 409, "service_identity_disabled", "Enable the service identity before creating tokens.")), nil
	}
	if code, pb := h.fieldsProblem(ctx, err, "Check the "+subject+" fields."); code != 0 {
		return fail(code, pb), nil
	}
	var zero T
	return zero, err
}

func serviceIdentityValue(v tenancy.ServiceIdentity) api.ServiceIdentity {
	return api.ServiceIdentity{Id: v.UserID, Name: v.Name, Description: v.Description, Email: v.Email, Active: v.DisabledAt == nil,
		DisabledAt: v.DisabledAt, CreatedBy: v.CreatedBy, CreatedAt: v.CreatedAt, Version: v.Version, Plugin: &v.Plugin}
}

func tokenValue(t tenancy.APIToken) api.APIToken {
	scopes := make([]api.APITokenScope, len(t.Scopes))
	for i, s := range t.Scopes {
		scopes[i] = api.APITokenScope(s)
	}
	return api.APIToken{Id: t.ID, Name: t.Name, Prefix: t.Prefix, Scopes: scopes, ExpiresAt: t.ExpiresAt, LastUsedAt: t.LastUsedAt,
		RevokedAt: t.RevokedAt, CreatedBy: t.CreatedBy, CreatedAt: t.CreatedAt}
}

func tokenList(rows []tenancy.APIToken) api.APITokenList {
	items := make([]api.APIToken, len(rows))
	for i, t := range rows {
		items[i] = tokenValue(t)
	}
	return api.APITokenList{Items: items}
}

func tokenScopes(in []api.APITokenScope) []string {
	out := make([]string, len(in))
	for i, s := range in {
		out[i] = string(s)
	}
	return out
}

func (h *handlers) ListServiceIdentities(ctx context.Context, req api.ListServiceIdentitiesRequestObject) (api.ListServiceIdentitiesResponseObject, error) {
	return tokenCall(h, ctx, "service identity", false, func(user uuid.UUID) (api.ListServiceIdentitiesResponseObject, error) {
		rows, err := h.tenancy.ListServiceIdentities(ctx, user, req.Workspace)
		items := make([]api.ServiceIdentity, len(rows))
		for i, v := range rows {
			items[i] = serviceIdentityValue(v)
		}
		return api.ListServiceIdentities200JSONResponse{Items: items}, err
	}, func(c int, pb api.Problem) api.ListServiceIdentitiesResponseObject {
		return api.ListServiceIdentitiesdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) CreateServiceIdentity(ctx context.Context, req api.CreateServiceIdentityRequestObject) (api.CreateServiceIdentityResponseObject, error) {
	return tokenCall(h, ctx, "service identity", false, func(user uuid.UUID) (api.CreateServiceIdentityResponseObject, error) {
		description := ""
		if req.Body.Description != nil {
			description = *req.Body.Description
		}
		v, err := h.tenancy.CreateServiceIdentity(ctx, user, req.Workspace, tenancyMeta(ctx), req.Body.Name, description)
		return api.CreateServiceIdentity201JSONResponse{Body: serviceIdentityValue(v), Headers: api.CreateServiceIdentity201ResponseHeaders{ETag: versionTag(v.Version)}}, err
	}, func(c int, pb api.Problem) api.CreateServiceIdentityResponseObject {
		return api.CreateServiceIdentitydefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) UpdateServiceIdentity(ctx context.Context, req api.UpdateServiceIdentityRequestObject) (api.UpdateServiceIdentityResponseObject, error) {
	return tokenCall(h, ctx, "service identity", false, func(user uuid.UUID) (api.UpdateServiceIdentityResponseObject, error) {
		v, err := h.tenancy.UpdateServiceIdentity(ctx, user, req.Workspace, req.ServiceIdentity, tenancyMeta(ctx), req.Params.IfMatch,
			req.Body.Name, req.Body.Description, req.Body.Active)
		return api.UpdateServiceIdentity200JSONResponse{Body: serviceIdentityValue(v), Headers: api.UpdateServiceIdentity200ResponseHeaders{ETag: versionTag(v.Version)}}, err
	}, func(c int, pb api.Problem) api.UpdateServiceIdentityResponseObject {
		return api.UpdateServiceIdentitydefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) ListServiceIdentityTokens(ctx context.Context, req api.ListServiceIdentityTokensRequestObject) (api.ListServiceIdentityTokensResponseObject, error) {
	return tokenCall(h, ctx, "API token", false, func(user uuid.UUID) (api.ListServiceIdentityTokensResponseObject, error) {
		rows, err := h.tenancy.ListAPITokens(ctx, user, req.Workspace, req.ServiceIdentity, true)
		return api.ListServiceIdentityTokens200JSONResponse(tokenList(rows)), err
	}, func(c int, pb api.Problem) api.ListServiceIdentityTokensResponseObject {
		return api.ListServiceIdentityTokensdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) CreateServiceIdentityToken(ctx context.Context, req api.CreateServiceIdentityTokenRequestObject) (api.CreateServiceIdentityTokenResponseObject, error) {
	return tokenCall(h, ctx, "API token", true, func(user uuid.UUID) (api.CreateServiceIdentityTokenResponseObject, error) {
		t, secret, err := h.tenancy.CreateAPIToken(ctx, user, req.Workspace, req.ServiceIdentity, true, tenancyMeta(ctx), req.Body.Name, tokenScopes(req.Body.Scopes), req.Body.ExpiresAt)
		return api.CreateServiceIdentityToken201JSONResponse{Token: tokenValue(t), Secret: secret}, err
	}, func(c int, pb api.Problem) api.CreateServiceIdentityTokenResponseObject {
		return api.CreateServiceIdentityTokendefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) RevokeServiceIdentityToken(ctx context.Context, req api.RevokeServiceIdentityTokenRequestObject) (api.RevokeServiceIdentityTokenResponseObject, error) {
	return tokenCall(h, ctx, "API token", false, func(user uuid.UUID) (api.RevokeServiceIdentityTokenResponseObject, error) {
		return api.RevokeServiceIdentityToken204Response{}, h.tenancy.RevokeAPIToken(ctx, user, req.Workspace, req.ServiceIdentity, req.Token, true, tenancyMeta(ctx))
	}, func(c int, pb api.Problem) api.RevokeServiceIdentityTokenResponseObject {
		return api.RevokeServiceIdentityTokendefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) ListMyAPITokens(ctx context.Context, req api.ListMyAPITokensRequestObject) (api.ListMyAPITokensResponseObject, error) {
	return tokenCall(h, ctx, "API token", false, func(user uuid.UUID) (api.ListMyAPITokensResponseObject, error) {
		rows, err := h.tenancy.ListAPITokens(ctx, user, req.Workspace, user, false)
		return api.ListMyAPITokens200JSONResponse(tokenList(rows)), err
	}, func(c int, pb api.Problem) api.ListMyAPITokensResponseObject {
		return api.ListMyAPITokensdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) CreateMyAPIToken(ctx context.Context, req api.CreateMyAPITokenRequestObject) (api.CreateMyAPITokenResponseObject, error) {
	return tokenCall(h, ctx, "API token", true, func(user uuid.UUID) (api.CreateMyAPITokenResponseObject, error) {
		t, secret, err := h.tenancy.CreateAPIToken(ctx, user, req.Workspace, user, false, tenancyMeta(ctx), req.Body.Name, tokenScopes(req.Body.Scopes), req.Body.ExpiresAt)
		return api.CreateMyAPIToken201JSONResponse{Token: tokenValue(t), Secret: secret}, err
	}, func(c int, pb api.Problem) api.CreateMyAPITokenResponseObject {
		return api.CreateMyAPITokendefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) RevokeMyAPIToken(ctx context.Context, req api.RevokeMyAPITokenRequestObject) (api.RevokeMyAPITokenResponseObject, error) {
	return tokenCall(h, ctx, "API token", false, func(user uuid.UUID) (api.RevokeMyAPITokenResponseObject, error) {
		return api.RevokeMyAPIToken204Response{}, h.tenancy.RevokeAPIToken(ctx, user, req.Workspace, user, req.Token, false, tenancyMeta(ctx))
	}, func(c int, pb api.Problem) api.RevokeMyAPITokenResponseObject {
		return api.RevokeMyAPITokendefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

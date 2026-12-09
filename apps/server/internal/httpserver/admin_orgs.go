package httpserver

import (
	"context"

	"github.com/oapi-codegen/runtime/types"

	"schoty/internal/api"
)

func (h *handlers) ListAllOrganizations(ctx context.Context, req api.ListAllOrganizationsRequestObject) (api.ListAllOrganizationsResponseObject, error) {
	fail := func(code int, p api.Problem) (api.ListAllOrganizationsResponseObject, error) {
		return api.ListAllOrganizationsdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: p}, nil
	}
	p, pr, status := h.signedIn(ctx)
	if pr != nil {
		return fail(status, *pr)
	}
	if err := h.Identity.RequireInstanceAdmin(ctx, p); err != nil {
		if code, pb := h.identityProblem(ctx, err); code != 0 {
			return fail(code, pb)
		}
		return nil, err
	}
	rows, next, err := h.tenancy.ListAllOrganizations(ctx, p.UserID, req.Params.Cursor, pageLimit(req.Params.Limit))
	if code, pb := h.tenancyProblem(ctx, err); code != 0 {
		return fail(code, pb)
	} else if err != nil {
		return nil, err
	}
	page := api.AdminOrganizationPage{NextCursor: next, Items: make([]struct {
		Id       types.UUID `json:"id"`
		IsMember bool       `json:"isMember"`
		Name     string     `json:"name"`
		Slug     string     `json:"slug"`
	}, 0, len(rows))}
	for _, r := range rows {
		page.Items = append(page.Items, struct {
			Id       types.UUID `json:"id"`
			IsMember bool       `json:"isMember"`
			Name     string     `json:"name"`
			Slug     string     `json:"slug"`
		}{r.ID, r.IsMember, r.Name, r.Slug})
	}
	return api.ListAllOrganizations200JSONResponse(page), nil
}

func (h *handlers) JoinOrganizationAsAdmin(ctx context.Context, req api.JoinOrganizationAsAdminRequestObject) (api.JoinOrganizationAsAdminResponseObject, error) {
	fail := func(code int, p api.Problem) (api.JoinOrganizationAsAdminResponseObject, error) {
		return api.JoinOrganizationAsAdmindefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: p}, nil
	}
	p, pr, status := h.signedIn(ctx)
	if pr != nil {
		return fail(status, *pr)
	}
	if err := h.Identity.RequireRecentAuth(p); err != nil {
		code, pb := h.tenancyProblem(ctx, err)
		return fail(code, pb)
	}
	if err := h.Identity.RequireInstanceAdmin(ctx, p); err != nil {
		if code, pb := h.identityProblem(ctx, err); code != 0 {
			return fail(code, pb)
		}
		return nil, err
	}
	err := h.tenancy.JoinOrganization(ctx, p.UserID, req.Org, tenancyMeta(ctx))
	if code, pb := h.tenancyProblem(ctx, err); code != 0 {
		return fail(code, pb)
	} else if err != nil {
		return nil, err
	}
	return api.JoinOrganizationAsAdmin204Response{}, nil
}

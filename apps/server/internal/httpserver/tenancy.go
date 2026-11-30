package httpserver

import (
	"context"
	"errors"
	"net/http"
	"strconv"

	"atlas/internal/api"
	"atlas/internal/identity"
	"atlas/internal/tenancy"
)

func organizationValue(org tenancy.Organization) api.Organization {
	return api.Organization{Id: org.ID, Slug: org.Slug, Name: org.Name, Role: api.OrgRole(org.Role), Version: org.Version}
}

func versionTag(v int64) *string {
	tag := strconv.Quote(strconv.FormatInt(v, 10))
	return &tag
}

func tenancyMeta(ctx context.Context) tenancy.AuditMeta {
	m := metaFrom(ctx)
	return tenancy.AuditMeta{IP: m.IP, RequestID: m.RequestID}
}

func (h *handlers) tenancyProblem(ctx context.Context, err error) (int, api.Problem) {
	status, code, message := 0, "", ""
	switch {
	case errors.Is(err, tenancy.ErrNotFound):
		status, code, message = http.StatusNotFound, "not_found", "Not found."
	case errors.Is(err, tenancy.ErrForbidden):
		status, code, message = http.StatusForbidden, "forbidden", "You don't have permission to do that."
	case errors.Is(err, identity.ErrRecentAuthRequired):
		status, code, message = http.StatusForbidden, "recent_auth_required", "Confirm your password again to continue."
	case errors.Is(err, tenancy.ErrInvalidPage):
		status, code, message = http.StatusBadRequest, "invalid_page", "Use a valid cursor and a limit from 1 to 100."
	case errors.Is(err, tenancy.ErrInvalidName):
		status, code, message = http.StatusUnprocessableEntity, "invalid_name", "Enter a name of 1 to 200 characters."
	case errors.Is(err, tenancy.ErrInvalidSlug):
		status, code, message = http.StatusUnprocessableEntity, "invalid_slug", "Use 2 to 63 lowercase letters, digits, or hyphens. Start with a letter or digit."
	case errors.Is(err, tenancy.ErrSlugTaken):
		status, code, message = http.StatusConflict, "slug_taken", "That organization slug is already in use."
	case errors.Is(err, tenancy.ErrVersionMissing):
		status, code, message = http.StatusPreconditionRequired, "version_required", "Send the current ETag in If-Match."
	case errors.Is(err, tenancy.ErrVersionInvalid):
		status, code, message = http.StatusBadRequest, "invalid_version", "If-Match must contain one strong version ETag."
	case errors.Is(err, tenancy.ErrVersionStale):
		status, code, message = http.StatusPreconditionFailed, "stale_version", "The organization changed. Fetch it again before editing."
	default:
		return 0, api.Problem{}
	}
	return status, h.prob(ctx, status, code, message)
}

func (h *handlers) ListOrganizations(ctx context.Context, req api.ListOrganizationsRequestObject) (api.ListOrganizationsResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ListOrganizationsdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	limit := int32(50)
	if req.Params.Limit != nil {
		limit = *req.Params.Limit
	}
	page, err := h.tenancy.ListOrganizations(ctx, p.UserID, req.Params.Cursor, limit)
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.ListOrganizationsdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	items := make([]api.Organization, 0, len(page.Items))
	for _, org := range page.Items {
		items = append(items, organizationValue(org))
	}
	return api.ListOrganizations200JSONResponse{Items: items, NextCursor: page.NextCursor}, nil
}

func (h *handlers) CreateOrganization(ctx context.Context, req api.CreateOrganizationRequestObject) (api.CreateOrganizationResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.CreateOrganizationdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	if err := h.Identity.RequireRecentAuth(p); err != nil {
		code, problem := h.tenancyProblem(ctx, err)
		return api.CreateOrganizationdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	}
	org, err := h.tenancy.CreateOrganization(ctx, p.UserID, tenancyMeta(ctx), req.Body.Slug, req.Body.Name)
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.CreateOrganizationdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.CreateOrganization201JSONResponse{
		Body: organizationValue(org), Headers: api.CreateOrganization201ResponseHeaders{ETag: versionTag(org.Version)},
	}, nil
}

func (h *handlers) GetOrganization(ctx context.Context, req api.GetOrganizationRequestObject) (api.GetOrganizationResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.GetOrganizationdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	org, err := h.tenancy.GetOrganization(ctx, p.UserID, req.Org)
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.GetOrganizationdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.GetOrganization200JSONResponse{
		Body: organizationValue(org), Headers: api.GetOrganization200ResponseHeaders{ETag: versionTag(org.Version)},
	}, nil
}

func (h *handlers) UpdateOrganization(ctx context.Context, req api.UpdateOrganizationRequestObject) (api.UpdateOrganizationResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.UpdateOrganizationdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	org, err := h.tenancy.UpdateOrganization(ctx, p.UserID, req.Org, tenancyMeta(ctx), req.Body.Name, req.Params.IfMatch)
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.UpdateOrganizationdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.UpdateOrganization200JSONResponse{
		Body: organizationValue(org), Headers: api.UpdateOrganization200ResponseHeaders{ETag: versionTag(org.Version)},
	}, nil
}

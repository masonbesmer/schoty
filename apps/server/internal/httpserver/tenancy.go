package httpserver

import (
	"context"
	"errors"
	"net/http"
	"strconv"

	"schoty/internal/api"
	"schoty/internal/identity"
	"schoty/internal/tenancy"

	"github.com/google/uuid"
)

// organizationValue renders org for caller p: callerCompliant also needs p's sign-in to have
// used a second factor (ADR 0066), so clients show the two-factor screen when the policy
// refuses this session.
func organizationValue(org tenancy.Organization, p identity.Principal) api.Organization {
	return api.Organization{Id: org.ID, Slug: org.Slug, Name: org.Name, Role: api.OrgRole(org.Role), Version: org.Version,
		PublicBoards: new(api.PublicBoardsSetting(org.PublicBoards)), RequireTwoFactor: &org.RequireTwoFactor,
		CallerCompliant: new(org.CallerCompliant && p.TwoFactorSession())}
}

func versionTag(v int64) *string {
	tag := strconv.Quote(strconv.FormatInt(v, 10))
	return &tag
}

func tenancyMeta(ctx context.Context) tenancy.AuditMeta {
	m := metaFrom(ctx)
	meta := tenancy.AuditMeta{IP: m.IP, RequestID: m.RequestID}
	if p, ok := principalFrom(ctx); ok && p.TokenID != uuid.Nil {
		meta.TokenID = &p.TokenID
		if p.RunID != uuid.Nil {
			meta.RunID, meta.PlanHash = &p.RunID, p.PlanHash
		}
	}
	return meta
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
	case errors.Is(err, tenancy.ErrInvalidAuditQuery):
		status, code, message = http.StatusUnprocessableEntity, "invalid_audit_query", "Use a valid cursor, a limit from 1 to 200, and filters of 1 to 100 characters."
	case errors.Is(err, tenancy.ErrInvalidPage):
		status, code, message = http.StatusBadRequest, "invalid_page", "Use a valid cursor and a limit from 1 to 100."
	case errors.Is(err, tenancy.ErrInvalidName):
		status, code, message = http.StatusUnprocessableEntity, "invalid_name", "Enter a name of 1 to 200 characters."
	case errors.Is(err, tenancy.ErrInvalidSlug):
		status, code, message = http.StatusUnprocessableEntity, "invalid_slug", "Use 2 to 63 lowercase letters, digits, or hyphens. Start with a letter or digit."
	case errors.Is(err, tenancy.ErrInvalidPublicBoards):
		status, code, message = http.StatusUnprocessableEntity, "invalid_public_boards", "Choose off, admins or managers."
	case errors.Is(err, tenancy.ErrTwoFactorRequired):
		status, code, message = http.StatusForbidden, "two_factor_required", twoFactorRequiredTitle
	case errors.Is(err, tenancy.ErrTwoFactorNotEnrolled):
		status, code, message = http.StatusUnprocessableEntity, "two_factor_not_enrolled", "Set up an authenticator app or a passkey, and sign in with it, before requiring two-factor authentication."
	case errors.Is(err, tenancy.ErrSlugTaken):
		status, code, message = http.StatusConflict, "slug_taken", "That slug is already in use."
	case errors.Is(err, tenancy.ErrVersionMissing):
		status, code, message = http.StatusPreconditionRequired, "version_required", "Send the current ETag in If-Match."
	case errors.Is(err, tenancy.ErrVersionInvalid):
		status, code, message = http.StatusBadRequest, "invalid_version", "If-Match must contain one strong version ETag."
	case errors.Is(err, tenancy.ErrVersionStale):
		status, code, message = http.StatusPreconditionFailed, "stale_version", "The resource changed. Fetch it again before editing."
	case errors.Is(err, tenancy.ErrInvalidRole):
		status, code, message = http.StatusUnprocessableEntity, "invalid_role", "Choose a permitted role."
	case errors.Is(err, tenancy.ErrInvalidProjectKey):
		status, code, message = http.StatusUnprocessableEntity, "invalid_project_key", "Use 2 to 10 uppercase letters or digits. Start with a letter."
	case errors.Is(err, tenancy.ErrProjectKeyTaken):
		status, code, message = http.StatusConflict, "project_key_taken", "That project key is already in use."
	case errors.Is(err, tenancy.ErrInvalidVisibility):
		status, code, message = http.StatusUnprocessableEntity, "invalid_visibility", "Choose private or organization visibility."
	case errors.Is(err, tenancy.ErrEmptyProjectPatch):
		status, code, message = http.StatusUnprocessableEntity, "empty_project_patch", "Provide at least one project setting."
	case errors.Is(err, tenancy.ErrPluginManaged):
		status, code, message = http.StatusConflict, "managed_by_plugin", "This service identity belongs to a plugin install. Manage it under Plugins."
	case errors.Is(err, tenancy.ErrIneligibleMember):
		status, code, message = http.StatusUnprocessableEntity, "ineligible_member", "That member cannot receive this access."
	case errors.Is(err, tenancy.ErrGrantTarget):
		status, code, message = http.StatusUnprocessableEntity, "invalid_grant_target", "Specify one user or one team."
	case errors.Is(err, tenancy.ErrGrantExists):
		status, code, message = http.StatusConflict, "grant_exists", "A grant already exists for that user or team."
	case errors.Is(err, tenancy.ErrLastOwner):
		status, code, message = http.StatusConflict, "last_owner", "At least one active owner must remain."
	case errors.Is(err, tenancy.ErrOpenInvite):
		status, code, message = http.StatusConflict, "invite_exists", "An open invitation already exists for this email."
	case errors.Is(err, tenancy.ErrAlreadyMember):
		status, code, message = http.StatusConflict, "already_member", "This email already belongs to an organization member."
	case errors.Is(err, tenancy.ErrInvalidInvite):
		status, code, message = http.StatusBadRequest, "invalid_token", "This invitation is invalid, already used, or expired."
	case errors.Is(err, identity.ErrInviteSignIn):
		status, code, message = http.StatusConflict, "invite_sign_in_required", "Sign in with the invited account to accept this invitation."
	case errors.Is(err, identity.ErrInviteCredentials):
		status, code, message = http.StatusUnprocessableEntity, "invalid_invite_credentials", "Provide a display name and password to create an account. Send only the token when signed in."
	default:
		return h.identityProblem(ctx, err)
	}
	return status, h.prob(ctx, status, code, message)
}

func (h *handlers) ListOrganizations(ctx context.Context, req api.ListOrganizationsRequestObject) (api.ListOrganizationsResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ListOrganizationsdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	page, err := h.tenancy.ListOrganizations(ctx, p.UserID, req.Params.Cursor, pageLimit(req.Params.Limit))
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.ListOrganizationsdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	items := make([]api.Organization, 0, len(page.Items))
	for _, org := range page.Items {
		items = append(items, organizationValue(org, p))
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
		Body: organizationValue(org, p), Headers: api.CreateOrganization201ResponseHeaders{ETag: versionTag(org.Version)},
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
		Body: organizationValue(org, p), Headers: api.GetOrganization200ResponseHeaders{ETag: versionTag(org.Version)},
	}, nil
}

func (h *handlers) UpdateOrganization(ctx context.Context, req api.UpdateOrganizationRequestObject) (api.UpdateOrganizationResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.UpdateOrganizationdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	org, err := h.tenancy.UpdateOrganization(ctx, p.UserID, req.Org, tenancyMeta(ctx), req.Body.Name, (*string)(req.Body.PublicBoards), req.Body.RequireTwoFactor, req.Params.IfMatch,
		h.Identity.RequireRecentAuth(p), p.TwoFactorSession())
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.UpdateOrganizationdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.UpdateOrganization200JSONResponse{
		Body: organizationValue(org, p), Headers: api.UpdateOrganization200ResponseHeaders{ETag: versionTag(org.Version)},
	}, nil
}

func pageLimit(limit *int32) int32 {
	if limit == nil {
		return 50
	}
	return *limit
}

func (h *handlers) recentlySignedIn(ctx context.Context) (identity.Principal, *api.Problem, int) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return p, problem, status
	}
	if err := h.Identity.RequireRecentAuth(p); err != nil {
		status, problem := h.tenancyProblem(ctx, err)
		return p, &problem, status
	}
	return p, nil, 0
}

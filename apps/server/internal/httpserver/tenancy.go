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

// workspaceValue renders workspace for caller p: callerCompliant also needs p's sign-in to have
// used a second factor (ADR 0066), so clients show the two-factor screen when the policy
// refuses this session.
func workspaceValue(workspace tenancy.Workspace, p identity.Principal) api.Workspace {
	return api.Workspace{Id: workspace.ID, Slug: workspace.Slug, Name: workspace.Name, Role: api.WorkspaceRole(workspace.Role), Version: workspace.Version,
		PublicBoards: new(api.PublicBoardsSetting(workspace.PublicBoards)), RequireTwoFactor: &workspace.RequireTwoFactor,
		CallerCompliant: new(workspace.CallerCompliant && p.TwoFactorSession())}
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

// viewOnlyTitle answers a change to a project the caller can only view (A17-3; ADR 0083 keeps workspace visibility view-only).
const viewOnlyTitle = "You can view this project. Ask a project manager for contributor access."

func (h *handlers) tenancyProblem(ctx context.Context, err error) (int, api.Problem) {
	status, code, message := 0, "", ""
	var taken tenancy.NameTakenError
	switch {
	case errors.As(err, &taken):
		status, code, message = http.StatusConflict, "name_taken", "Another "+taken.Kind+" has this name. Names are unique in any letter case, so pickers can tell them apart."
	case errors.Is(err, tenancy.ErrNotFound):
		status, code, message = http.StatusNotFound, "not_found", "Not found."
	case errors.Is(err, tenancy.ErrViewOnly):
		status, code, message = http.StatusForbidden, "forbidden", viewOnlyTitle
	case errors.Is(err, tenancy.ErrForbidden):
		status, code, message = http.StatusForbidden, "forbidden", "You don't have permission to do that."
	case errors.Is(err, identity.ErrRecentAuthRequired):
		status, code, message = http.StatusForbidden, "recent_auth_required", "Confirm your password again to continue."
		if p, ok := principalFrom(ctx); ok && p.TokenID != uuid.Nil {
			message = "This change needs your password confirmed, which an API token cannot do. Make it in the Schoty web app."
		}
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
		status, code, message = http.StatusUnprocessableEntity, "two_factor_not_enrolled", "Set up an authenticator app or a passkey, and sign in with it, before requiring two-step verification."
	case errors.Is(err, tenancy.ErrSlugTaken):
		status, code, message = http.StatusConflict, "slug_taken", "That slug is already in use."
	case errors.Is(err, tenancy.ErrVersionMissing):
		status, code, message = http.StatusPreconditionRequired, "version_required", "Send the current ETag in If-Match."
	case errors.Is(err, tenancy.ErrVersionInvalid):
		status, code, message = http.StatusBadRequest, "invalid_version", "If-Match must contain one strong version ETag."
	case errors.Is(err, tenancy.ErrVersionStale):
		status, code, message = http.StatusPreconditionFailed, "stale_version", "The resource changed since it was loaded. Load it again, then repeat the change."
	case errors.Is(err, tenancy.ErrInvalidRole):
		status, code, message = http.StatusUnprocessableEntity, "invalid_role", "Choose a permitted role."
	case errors.Is(err, tenancy.ErrInvalidProjectKey):
		status, code, message = http.StatusUnprocessableEntity, "invalid_project_key", "Use 2 to 10 capital letters or digits, starting with a letter."
	case errors.Is(err, tenancy.ErrProjectKeyTaken):
		status, code, message = http.StatusConflict, "project_key_taken", "That project key is already in use."
	case errors.Is(err, tenancy.ErrInvalidVisibility):
		status, code, message = http.StatusUnprocessableEntity, "invalid_visibility", "Choose private or workspace visibility."
	case errors.Is(err, tenancy.ErrEmptyProjectPatch):
		status, code, message = http.StatusUnprocessableEntity, "empty_project_patch", "Provide at least one project setting."
	case errors.Is(err, tenancy.ErrPluginManaged):
		status, code, message = http.StatusConflict, "managed_by_plugin", "This service identity belongs to a plugin install. Manage it under Plugins."
	case errors.Is(err, tenancy.ErrIneligibleMember):
		status, code, message = http.StatusUnprocessableEntity, "ineligible_member", "That member cannot receive this access."
	case errors.Is(err, tenancy.ErrGrantExists):
		status, code, message = http.StatusConflict, "grant_exists", "That person already has a grant on this project."
	case errors.Is(err, tenancy.ErrLastOwner):
		status, code, message = http.StatusConflict, "last_owner", "At least one active owner must remain."
	case errors.Is(err, tenancy.ErrOpenInvite):
		status, code, message = http.StatusConflict, "invite_exists", "An open invitation already exists for this email."
	case errors.Is(err, tenancy.ErrAlreadyMember):
		status, code, message = http.StatusConflict, "already_member", "This email already belongs to a workspace member."
	case errors.Is(err, tenancy.ErrInvalidInvite):
		status, code, message = http.StatusBadRequest, "invalid_token", "This invitation is invalid, already used, or expired."
	case errors.Is(err, tenancy.ErrInviteWrongAccount):
		status, code, message = http.StatusForbidden, "invite_wrong_account", "This invitation is for a different email address. Sign out, then use the account it was sent to."
	case errors.Is(err, identity.ErrInviteSignIn):
		status, code, message = http.StatusConflict, "invite_sign_in_required", "Sign in with the invited account to accept this invitation."
	case errors.Is(err, identity.ErrInviteCredentials):
		status, code, message = http.StatusUnprocessableEntity, "invalid_invite_credentials", "Provide a display name and password to create an account. Send only the token when signed in."
	case errors.As(err, new(tenancy.IssueFieldError)):
		return h.fieldsProblem(ctx, err, "Check the fields.")
	default:
		return h.identityProblem(ctx, err)
	}
	return status, h.prob(ctx, status, code, message)
}

func (h *handlers) ListWorkspaces(ctx context.Context, req api.ListWorkspacesRequestObject) (api.ListWorkspacesResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ListWorkspacesdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	page, err := h.tenancy.ListWorkspaces(ctx, p.UserID, req.Params.Cursor, pageLimit(req.Params.Limit))
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.ListWorkspacesdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	items := make([]api.Workspace, 0, len(page.Items))
	for _, workspace := range page.Items {
		items = append(items, workspaceValue(workspace, p))
	}
	return api.ListWorkspaces200JSONResponse{Items: items, NextCursor: page.NextCursor}, nil
}

func (h *handlers) CreateWorkspace(ctx context.Context, req api.CreateWorkspaceRequestObject) (api.CreateWorkspaceResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.CreateWorkspacedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	if err := h.Identity.RequireRecentAuth(p); err != nil {
		code, problem := h.tenancyProblem(ctx, err)
		return api.CreateWorkspacedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	}
	workspace, err := h.tenancy.CreateWorkspace(ctx, p.UserID, tenancyMeta(ctx), req.Body.Slug, req.Body.Name)
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.CreateWorkspacedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.CreateWorkspace201JSONResponse{
		Body: workspaceValue(workspace, p), Headers: api.CreateWorkspace201ResponseHeaders{ETag: versionTag(workspace.Version)},
	}, nil
}

func (h *handlers) GetWorkspace(ctx context.Context, req api.GetWorkspaceRequestObject) (api.GetWorkspaceResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.GetWorkspacedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	workspace, err := h.tenancy.GetWorkspace(ctx, p.UserID, req.Workspace)
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.GetWorkspacedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.GetWorkspace200JSONResponse{
		Body: workspaceValue(workspace, p), Headers: api.GetWorkspace200ResponseHeaders{ETag: versionTag(workspace.Version)},
	}, nil
}

func (h *handlers) UpdateWorkspace(ctx context.Context, req api.UpdateWorkspaceRequestObject) (api.UpdateWorkspaceResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.UpdateWorkspacedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	workspace, err := h.tenancy.UpdateWorkspace(ctx, p.UserID, req.Workspace, tenancyMeta(ctx), req.Body.Name, (*string)(req.Body.PublicBoards), req.Body.RequireTwoFactor, req.Params.IfMatch,
		h.Identity.RequireRecentAuth(p), p.TwoFactorSession())
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.UpdateWorkspacedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.UpdateWorkspace200JSONResponse{
		Body: workspaceValue(workspace, p), Headers: api.UpdateWorkspace200ResponseHeaders{ETag: versionTag(workspace.Version)},
	}, nil
}

func pageLimit(limit *int32) int32 {
	if limit == nil {
		return 50
	}
	return *limit
}

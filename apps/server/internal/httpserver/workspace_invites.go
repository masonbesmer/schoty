package httpserver

import (
	"context"
	"net/http"

	"schoty/internal/api"
	"schoty/internal/identity"
	"schoty/internal/tenancy"

	"github.com/google/uuid"
)

func workspaceInviteValue(invite tenancy.Invite) api.WorkspaceInvite {
	return api.WorkspaceInvite{Id: invite.ID, Email: invite.EmailNormalized, Role: api.WorkspaceInvitedRole(invite.Role),
		CreatedAt: invite.CreatedAt, ExpiresAt: invite.ExpiresAt, CreatedBy: invite.CreatedBy, CreatedByName: invite.CreatedByName}
}

// inviteSecret is the invitation's one-time token for the answer. An API token gets none: whoever has it could join as
// the invited person (ADR 0201). A person makes a new one in the web app and sends it.
func inviteSecret(p identity.Principal, token string) *string {
	if p.TokenID != uuid.Nil {
		return nil
	}
	return &token
}

func (h *handlers) ListWorkspaceInvites(ctx context.Context, req api.ListWorkspaceInvitesRequestObject) (api.ListWorkspaceInvitesResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ListWorkspaceInvitesdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	page, err := h.tenancy.ListWorkspaceInvites(ctx, p.UserID, req.Workspace, req.Params.Cursor, pageLimit(req.Params.Limit))
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.ListWorkspaceInvitesdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	items := make([]api.WorkspaceInvite, len(page.Items))
	for i, invite := range page.Items {
		items[i] = workspaceInviteValue(invite)
	}
	return api.ListWorkspaceInvites200JSONResponse{Items: items, NextCursor: page.NextCursor}, nil
}

func (h *handlers) CreateWorkspaceInvite(ctx context.Context, req api.CreateWorkspaceInviteRequestObject) (api.CreateWorkspaceInviteResponseObject, error) {
	p, problem, status := h.recentlySignedIn(ctx)
	if problem != nil {
		return api.CreateWorkspaceInvitedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	invite, token, err := h.Identity.CreateWorkspaceInvite(ctx, metaFrom(ctx), p, req.Workspace, req.Body.Email, string(req.Body.Role))
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.CreateWorkspaceInvitedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.CreateWorkspaceInvite201JSONResponse{Invite: workspaceInviteValue(invite), Token: inviteSecret(p, token)}, nil
}

func (h *handlers) RenewWorkspaceInvite(ctx context.Context, req api.RenewWorkspaceInviteRequestObject) (api.RenewWorkspaceInviteResponseObject, error) {
	p, problem, status := h.recentlySignedIn(ctx)
	if problem != nil {
		return api.RenewWorkspaceInvitedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	invite, token, err := h.Identity.RenewWorkspaceInvite(ctx, metaFrom(ctx), p, req.Workspace, req.Invite)
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.RenewWorkspaceInvitedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.RenewWorkspaceInvite201JSONResponse{Invite: workspaceInviteValue(invite), Token: inviteSecret(p, token)}, nil
}

func (h *handlers) RevokeWorkspaceInvite(ctx context.Context, req api.RevokeWorkspaceInviteRequestObject) (api.RevokeWorkspaceInviteResponseObject, error) {
	p, problem, status := h.recentlySignedIn(ctx)
	if problem != nil {
		return api.RevokeWorkspaceInvitedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	err := h.tenancy.RevokeWorkspaceInvite(ctx, p.UserID, req.Workspace, req.Invite, tenancyMeta(ctx))
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.RevokeWorkspaceInvitedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.RevokeWorkspaceInvite204Response{}, nil
}

func (h *handlers) RedeemWorkspaceInvite(ctx context.Context, req api.RedeemWorkspaceInviteRequestObject) (api.RedeemWorkspaceInviteResponseObject, error) {
	var principal *identity.Principal
	if p, ok := principalFrom(ctx); ok {
		if p.MFAPending {
			status := http.StatusUnauthorized
			return api.RedeemWorkspaceInvitedefaultApplicationProblemPlusJSONResponse{StatusCode: status,
				Body: h.prob(ctx, status, "mfa_required", "Second factor required.")}, nil
		}
		principal = &p
	}
	body := req.Body
	session, role, err := h.Identity.RedeemWorkspaceInvite(ctx, metaFrom(ctx), principal, req.Workspace, body.Token, body.DisplayName, body.Password)
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.RedeemWorkspaceInvitedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	response := api.RedeemWorkspaceInvite201JSONResponse{
		Body: api.WorkspaceInviteRedeemed{WorkspaceId: req.Workspace, Role: api.WorkspaceInvitedRole(role)},
	}
	if session.Secret != "" {
		cookie := h.Sec.sessionCookie(session.Secret, session.ExpiresAt)
		response.Headers.SetCookie = &cookie
	}
	return response, nil
}

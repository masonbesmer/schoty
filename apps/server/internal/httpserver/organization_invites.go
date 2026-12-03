package httpserver

import (
	"context"
	"net/http"

	"schoty/internal/api"
	"schoty/internal/identity"
	"schoty/internal/tenancy"
)

func orgInviteValue(invite tenancy.Invite) api.OrgInvite {
	return api.OrgInvite{Id: invite.ID, Email: invite.EmailNormalized, Role: api.OrgInvitedRole(invite.Role),
		CreatedAt: invite.CreatedAt, ExpiresAt: invite.ExpiresAt}
}

func (h *handlers) ListOrganizationInvites(ctx context.Context, req api.ListOrganizationInvitesRequestObject) (api.ListOrganizationInvitesResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ListOrganizationInvitesdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	page, err := h.tenancy.ListOrganizationInvites(ctx, p.UserID, req.Org, req.Params.Cursor, pageLimit(req.Params.Limit))
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.ListOrganizationInvitesdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	items := make([]api.OrgInvite, len(page.Items))
	for i, invite := range page.Items {
		items[i] = orgInviteValue(invite)
	}
	return api.ListOrganizationInvites200JSONResponse{Items: items, NextCursor: page.NextCursor}, nil
}

func (h *handlers) CreateOrganizationInvite(ctx context.Context, req api.CreateOrganizationInviteRequestObject) (api.CreateOrganizationInviteResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.CreateOrganizationInvitedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	invite, token, err := h.Identity.CreateOrganizationInvite(ctx, metaFrom(ctx), p, req.Org, req.Body.Email, string(req.Body.Role))
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.CreateOrganizationInvitedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.CreateOrganizationInvite201JSONResponse{Invite: orgInviteValue(invite), Token: token}, nil
}

func (h *handlers) RevokeOrganizationInvite(ctx context.Context, req api.RevokeOrganizationInviteRequestObject) (api.RevokeOrganizationInviteResponseObject, error) {
	p, problem, status := h.recentlySignedIn(ctx)
	if problem != nil {
		return api.RevokeOrganizationInvitedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	err := h.tenancy.RevokeOrganizationInvite(ctx, p.UserID, req.Org, req.Invite, tenancyMeta(ctx))
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.RevokeOrganizationInvitedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.RevokeOrganizationInvite204Response{}, nil
}

func (h *handlers) RedeemOrganizationInvite(ctx context.Context, req api.RedeemOrganizationInviteRequestObject) (api.RedeemOrganizationInviteResponseObject, error) {
	var principal *identity.Principal
	if p, ok := principalFrom(ctx); ok {
		if p.MFAPending {
			status := http.StatusUnauthorized
			return api.RedeemOrganizationInvitedefaultApplicationProblemPlusJSONResponse{StatusCode: status,
				Body: h.prob(ctx, status, "mfa_required", "Second factor required.")}, nil
		}
		principal = &p
	}
	body := req.Body
	session, role, err := h.Identity.RedeemOrganizationInvite(ctx, metaFrom(ctx), principal, req.Org, body.Token, body.DisplayName, body.Password)
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.RedeemOrganizationInvitedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	response := api.RedeemOrganizationInvite201JSONResponse{
		Body: api.OrgInviteRedeemed{OrganizationId: req.Org, Role: api.OrgInvitedRole(role)},
	}
	if session.Secret != "" {
		cookie := h.Sec.sessionCookie(session.Secret, session.ExpiresAt)
		response.Headers.SetCookie = &cookie
	}
	return response, nil
}

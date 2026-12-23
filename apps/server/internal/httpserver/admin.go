package httpserver

import (
	"context"

	"schoty/internal/api"
	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
)

func toInvite(i sqlcdb.Invite) api.Invite {
	return api.Invite{Id: i.ID, Email: i.EmailNormalized, ExpiresAt: i.ExpiresAt, CreatedAt: i.CreatedAt}
}

func (h *handlers) CreateInvite(ctx context.Context, req api.CreateInviteRequestObject) (api.CreateInviteResponseObject, error) {
	p, pr, code := h.signedIn(ctx)
	if pr != nil {
		return api.CreateInvitedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: *pr}, nil
	}
	res, err := h.Identity.CreateInvite(ctx, metaFrom(ctx), p, req.Body.Email)
	if code, pb := h.identityProblem(ctx, err); code != 0 {
		return api.CreateInvitedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: pb}, nil
	} else if err != nil {
		return nil, err
	}
	return api.CreateInvite201JSONResponse{Invite: toInvite(res.Invite), Token: res.Token}, nil
}

func (h *handlers) ListInvites(ctx context.Context, req api.ListInvitesRequestObject) (api.ListInvitesResponseObject, error) {
	p, pr, code := h.signedIn(ctx)
	if pr != nil {
		return api.ListInvitesdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: *pr}, nil
	}
	limit := pageLimit(req.Params.Limit)
	var before *uuid.UUID
	if c := req.Params.Cursor; c != nil {
		id, err := uuid.Parse(*c)
		if before = &id; err != nil {
			limit = 0
		}
	}
	if limit < 1 || limit > 100 {
		return api.ListInvitesdefaultApplicationProblemPlusJSONResponse{StatusCode: 400,
			Body: h.prob(ctx, 400, "invalid_page", "Use a valid cursor and a limit from 1 to 100.")}, nil
	}
	rows, err := h.Identity.Invites(ctx, p, before, limit+1)
	if code, pb := h.identityProblem(ctx, err); code != 0 {
		return api.ListInvitesdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: pb}, nil
	} else if err != nil {
		return nil, err
	}
	var next *string
	if len(rows) > int(limit) {
		rows = rows[:limit]
		next = new(rows[limit-1].ID.String())
	}
	items := make([]api.Invite, len(rows))
	for i, r := range rows {
		items[i] = toInvite(r)
	}
	return api.ListInvites200JSONResponse{Items: items, NextCursor: next}, nil
}

func (h *handlers) RevokeInvite(ctx context.Context, req api.RevokeInviteRequestObject) (api.RevokeInviteResponseObject, error) {
	p, pr, code := h.signedIn(ctx)
	if pr != nil {
		return api.RevokeInvitedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: *pr}, nil
	}
	err := h.Identity.RevokeInvite(ctx, metaFrom(ctx), p, uuid.UUID(req.Invite))
	if code, pb := h.identityProblem(ctx, err); code != 0 {
		return api.RevokeInvitedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: pb}, nil
	} else if err != nil {
		return nil, err
	}
	return api.RevokeInvite204Response{}, nil
}

func (h *handlers) CreatePasswordReset(ctx context.Context, req api.CreatePasswordResetRequestObject) (api.CreatePasswordResetResponseObject, error) {
	p, pr, code := h.signedIn(ctx)
	if pr != nil {
		return api.CreatePasswordResetdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: *pr}, nil
	}
	tok, exp, err := h.Identity.CreatePasswordReset(ctx, metaFrom(ctx), p, uuid.UUID(req.User))
	if code, pb := h.identityProblem(ctx, err); code != 0 {
		return api.CreatePasswordResetdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: pb}, nil
	} else if err != nil {
		return nil, err
	}
	return api.CreatePasswordReset201JSONResponse{Token: tok, ExpiresAt: exp}, nil
}

func (h *handlers) RedeemInvite(ctx context.Context, req api.RedeemInviteRequestObject) (api.RedeemInviteResponseObject, error) {
	res, err := h.Identity.RedeemInvite(ctx, metaFrom(ctx), req.Body.Token, req.Body.DisplayName, req.Body.Password)
	if code, pb := h.identityProblem(ctx, err); code != 0 {
		if pb.Code == "invalid_token" { // typed at /invite, not a link (P21-019)
			pb.Title = "This invitation token is invalid, already used, or expired."
		}
		return api.RedeemInvitedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: pb}, nil
	} else if err != nil {
		return nil, err
	}
	cookie := h.Sec.sessionCookie(res.Secret, res.ExpiresAt)
	return api.RedeemInvite201JSONResponse{Body: me(res), Headers: api.RedeemInvite201ResponseHeaders{SetCookie: &cookie}}, nil
}

func (h *handlers) ResetPassword(ctx context.Context, req api.ResetPasswordRequestObject) (api.ResetPasswordResponseObject, error) {
	err := h.Identity.ResetPassword(ctx, metaFrom(ctx), req.Body.Token, req.Body.Password)
	if code, pb := h.identityProblem(ctx, err); code != 0 {
		if pb.Code == "invalid_token" { // a recovery token typed at /reset, not a link (QA A01-4)
			pb.Title = "This recovery token is invalid, already used, or expired."
		}
		return api.ResetPassworddefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: pb}, nil
	} else if err != nil {
		return nil, err
	}
	return api.ResetPassword204Response{}, nil
}

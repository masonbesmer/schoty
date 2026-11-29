package httpserver

import (
	"context"
	"errors"
	"net/url"

	"atlas/internal/api"
	"atlas/internal/identity"
)

func init() { csrfExempt["/api/v1/auth/token"] = true } // public client, PKCE-protected, no cookies

func (h *handlers) AuthorizeNative(ctx context.Context, req api.AuthorizeNativeRequestObject) (api.AuthorizeNativeResponseObject, error) {
	q := req.Params
	if err := identity.ValidateAuthorizeRequest(q.ClientId, q.RedirectUri, q.CodeChallenge, string(q.CodeChallengeMethod)); err != nil {
		// Never redirect to an unvalidated URI: show an error instead.
		return api.AuthorizeNativedefaultApplicationProblemPlusJSONResponse{StatusCode: 400, Body: h.prob(ctx, 400, "invalid_authorize_request", "This sign-in request is not valid.")}, nil
	}
	p, ok := principalFrom(ctx)
	if !ok || p.MFAPending {
		// Sign in on the web app, then come back to this exact URL.
		self := url.URL{Path: "/api/v1/auth/authorize", RawQuery: url.Values{
			"client_id": {q.ClientId}, "redirect_uri": {q.RedirectUri}, "code_challenge": {q.CodeChallenge},
			"code_challenge_method": {string(q.CodeChallengeMethod)}, "state": {q.State},
		}.Encode()}
		loc := "/login?" + url.Values{"next": {self.String()}}.Encode()
		return api.AuthorizeNative302Response{Headers: api.AuthorizeNative302ResponseHeaders{Location: &loc}}, nil
	}
	code, err := h.Identity.IssueAuthCode(ctx, metaFrom(ctx), p, q.ClientId, q.RedirectUri, q.CodeChallenge, string(q.CodeChallengeMethod))
	if err != nil {
		return nil, err
	}
	cb, err := url.Parse(q.RedirectUri)
	if err != nil {
		return nil, err
	}
	cb.RawQuery = url.Values{"code": {code}, "state": {q.State}}.Encode()
	loc := cb.String()
	return api.AuthorizeNative302Response{Headers: api.AuthorizeNative302ResponseHeaders{Location: &loc}}, nil
}

func (h *handlers) NativeToken(ctx context.Context, req api.NativeTokenRequestObject) (api.NativeTokenResponseObject, error) {
	b := req.Body
	str := func(p *string) string {
		if p == nil {
			return ""
		}
		return *p
	}
	var t identity.NativeTokens
	var err error
	switch b.GrantType {
	case api.AuthorizationCode:
		t, err = h.Identity.ExchangeCode(ctx, metaFrom(ctx), str(b.Code), str(b.CodeVerifier), str(b.ClientId), str(b.RedirectUri), str(b.DeviceName))
	case api.RefreshToken:
		t, err = h.Identity.RefreshNative(ctx, metaFrom(ctx), str(b.RefreshToken))
	default:
		err = identity.ErrInvalidGrant
	}
	if errors.Is(err, identity.ErrInvalidGrant) {
		return api.NativeTokendefaultApplicationProblemPlusJSONResponse{StatusCode: 400, Body: h.prob(ctx, 400, "invalid_grant", "Sign in again.")}, nil
	} else if err != nil {
		return nil, err
	}
	return api.NativeToken200JSONResponse{AccessToken: t.AccessToken, RefreshToken: t.RefreshToken, TokenType: api.Bearer,
		ExpiresIn: int32(t.ExpiresIn.Seconds()), User: me(identity.SessionResult{User: t.User})}, nil
}

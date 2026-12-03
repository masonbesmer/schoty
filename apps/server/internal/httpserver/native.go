package httpserver

import (
	"context"
	"errors"
	"net/url"

	"schoty/internal/api"
	"schoty/internal/identity"
)

func init() { csrfExempt["/api/v1/auth/token"] = true } // public client, PKCE-protected, no cookies

// AuthorizeNative never issues a code: a GET must not grant anything (any app claiming
// the redirect scheme could start it). It routes the browser to the consent page,
// through sign-in when needed (security review fix).
func (h *handlers) AuthorizeNative(ctx context.Context, req api.AuthorizeNativeRequestObject) (api.AuthorizeNativeResponseObject, error) {
	q := req.Params
	if err := identity.ValidateAuthorizeRequest(q.ClientId, q.RedirectUri, q.CodeChallenge, string(q.CodeChallengeMethod)); err != nil {
		return api.AuthorizeNativedefaultApplicationProblemPlusJSONResponse{StatusCode: 400, Body: h.prob(ctx, 400, "invalid_authorize_request", "This sign-in request is not valid.")}, nil
	}
	consent := "/authorize?" + url.Values{
		"client_id": {q.ClientId}, "redirect_uri": {q.RedirectUri}, "code_challenge": {q.CodeChallenge},
		"code_challenge_method": {string(q.CodeChallengeMethod)}, "state": {q.State},
	}.Encode()
	loc := consent
	if p, ok := principalFrom(ctx); !ok || p.MFAPending {
		loc = "/login?" + url.Values{"next": {consent}}.Encode()
	}
	return api.AuthorizeNative302Response{Headers: api.AuthorizeNative302ResponseHeaders{Location: &loc}}, nil
}

// ApproveNative issues the code after explicit approval on the consent page. It is an
// unsafe method, so the authenticate middleware already required this instance's Origin.
func (h *handlers) ApproveNative(ctx context.Context, req api.ApproveNativeRequestObject) (api.ApproveNativeResponseObject, error) {
	p, pr, code := h.signedIn(ctx)
	if pr != nil {
		return api.ApproveNativedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: *pr}, nil
	}
	b := req.Body
	if len(b.State) < 16 || len(b.State) > 200 {
		return api.ApproveNativedefaultApplicationProblemPlusJSONResponse{StatusCode: 400, Body: h.prob(ctx, 400, "invalid_authorize_request", "This sign-in request is not valid.")}, nil
	}
	authCode, err := h.Identity.IssueAuthCode(ctx, metaFrom(ctx), p, b.ClientId, b.RedirectUri, b.CodeChallenge, string(b.CodeChallengeMethod))
	if errors.Is(err, identity.ErrInvalidClient) || errors.Is(err, identity.ErrInvalidGrant) {
		return api.ApproveNativedefaultApplicationProblemPlusJSONResponse{StatusCode: 400, Body: h.prob(ctx, 400, "invalid_authorize_request", "This sign-in request is not valid.")}, nil
	} else if errors.Is(err, identity.ErrRecentAuthRequired) {
		return api.ApproveNativedefaultApplicationProblemPlusJSONResponse{StatusCode: 403, Body: h.prob(ctx, 403, "recent_auth_required", "Confirm your password to allow this sign-in.")}, nil
	} else if err != nil {
		return nil, err
	}
	cb, err := url.Parse(b.RedirectUri)
	if err != nil {
		return nil, err
	}
	cb.RawQuery = url.Values{"code": {authCode}, "state": {b.State}}.Encode()
	return api.ApproveNative200JSONResponse{RedirectTo: cb.String()}, nil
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

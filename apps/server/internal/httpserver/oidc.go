package httpserver

import (
	"context"
	"errors"
	"net/url"

	"schoty/internal/api"
	"schoty/internal/identity"
)

func loginError(code string) *string {
	loc := "/login?" + url.Values{"error": {code}}.Encode()
	return &loc
}

func (h *handlers) OidcStart(ctx context.Context, req api.OidcStartRequestObject) (api.OidcStartResponseObject, error) {
	var p *identity.Principal
	if pr, ok := principalFrom(ctx); ok && !pr.MFAPending {
		p = &pr
	}
	next := ""
	if req.Params.Next != nil {
		next = *req.Params.Next
	}
	loc, binding, err := h.Identity.OIDCStart(ctx, p, string(req.Params.Mode), next)
	switch {
	case err == nil:
		cookie := h.Sec.oidcBindingCookie(binding, identity.OIDCBindingTTL)
		return api.OidcStart302Response{Headers: api.OidcStart302ResponseHeaders{Location: &loc, SetCookie: &cookie}}, nil
	case errors.Is(err, identity.ErrRecentAuthRequired):
		return api.OidcStart302Response{Headers: api.OidcStart302ResponseHeaders{Location: loginError("recent_auth_required")}}, nil
	case errors.Is(err, identity.ErrUnauthenticated):
		return api.OidcStart302Response{Headers: api.OidcStart302ResponseHeaders{Location: loginError("sign_in_required")}}, nil
	case errors.Is(err, identity.ErrOIDCDisabled), errors.Is(err, identity.ErrOIDCFailed):
		return api.OidcStart302Response{Headers: api.OidcStart302ResponseHeaders{Location: loginError("sso_unavailable")}}, nil
	}
	return nil, err
}

func (h *handlers) OidcCallback(ctx context.Context, req api.OidcCallbackRequestObject) (api.OidcCallbackResponseObject, error) {
	redirect := func(loc *string) (api.OidcCallbackResponseObject, error) {
		return api.OidcCallback302Response{Headers: api.OidcCallback302ResponseHeaders{Location: loc}}, nil
	}
	q := req.Params
	if q.Error != nil || q.Code == nil || q.State == nil {
		return redirect(loginError("sso_cancelled"))
	}
	binding, _ := ctx.Value(oidcBindingKey{}).(string)
	var caller *identity.Principal
	if p, ok := principalFrom(ctx); ok {
		caller = &p
	}
	res, err := h.Identity.OIDCCallback(ctx, metaFrom(ctx), *q.Code, *q.State, binding, caller)
	switch {
	case errors.Is(err, identity.ErrOIDCNotLinked):
		return redirect(loginError("sso_not_linked"))
	case errors.Is(err, identity.ErrOIDCNotAllowed):
		return redirect(loginError("sso_not_allowed"))
	case errors.Is(err, identity.ErrOIDCAlreadyLinked):
		return redirect(loginError("sso_linked_elsewhere"))
	case errors.Is(err, identity.ErrOIDCHasLink):
		return redirect(loginError("sso_account_has_link"))
	case errors.Is(err, identity.ErrCeremonyExpired), errors.Is(err, identity.ErrOIDCFailed), errors.Is(err, identity.ErrOIDCDisabled):
		return redirect(loginError("sso_failed"))
	case err != nil:
		return nil, err
	}
	next := res.Next
	if res.Session == nil { // linked: tell the (same-site) page so it can confirm
		if u, err := url.Parse(next); err == nil {
			v := u.Query()
			v.Set("sso", "linked")
			u.RawQuery = v.Encode()
			next = u.String()
		}
		return redirect(&next)
	}
	cookie := h.Sec.sessionCookie(res.Session.Secret, res.Session.ExpiresAt)
	if res.Session.MFARequired {
		next = "/login?" + url.Values{"mfa": {"1"}, "next": {res.Next}}.Encode()
	}
	return api.OidcCallback302Response{Headers: api.OidcCallback302ResponseHeaders{Location: &next, SetCookie: &cookie}}, nil
}

func (h *handlers) GetSSOLink(ctx context.Context, _ api.GetSSOLinkRequestObject) (api.GetSSOLinkResponseObject, error) {
	p, pr, code := h.signedIn(ctx)
	if pr != nil {
		return api.GetSSOLinkdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: *pr}, nil
	}
	link, err := h.Identity.SSOLinkOf(ctx, p)
	if err != nil {
		return nil, err
	}
	if link == nil {
		return api.GetSSOLink200JSONResponse{Linked: false}, nil
	}
	return api.GetSSOLink200JSONResponse{Linked: true, Issuer: &link.Issuer, LinkedAt: &link.LinkedAt}, nil
}

func (h *handlers) UnlinkSSO(ctx context.Context, _ api.UnlinkSSORequestObject) (api.UnlinkSSOResponseObject, error) {
	p, pr, code := h.signedIn(ctx)
	if pr != nil {
		return api.UnlinkSSOdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: *pr}, nil
	}
	err := h.Identity.UnlinkSSO(ctx, metaFrom(ctx), p)
	if code, pb := h.identityProblem(ctx, err); code != 0 {
		return api.UnlinkSSOdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: pb}, nil
	} else if err != nil {
		return nil, err
	}
	return api.UnlinkSSO204Response{}, nil
}

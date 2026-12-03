package httpserver

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"

	"schoty/internal/api"
	"schoty/internal/identity"
)

func (h *handlers) passkeyProblem(ctx context.Context, err error) (int, api.Problem) {
	switch {
	case errors.Is(err, identity.ErrPasskeyUnavailable):
		return 409, h.prob(ctx, 409, "passkeys_unavailable", "Passkeys need this server to be reached over HTTPS.")
	case errors.Is(err, identity.ErrPasskeyFailed):
		return 401, h.prob(ctx, 401, "passkey_failed", "The passkey could not be verified.")
	case errors.Is(err, identity.ErrCeremonyExpired):
		return 400, h.prob(ctx, 400, "ceremony_expired", "The passkey request expired. Try again.")
	}
	return h.mfaProblem(ctx, err)
}

func (h *handlers) PasskeyRegistrationOptions(ctx context.Context, _ api.PasskeyRegistrationOptionsRequestObject) (api.PasskeyRegistrationOptionsResponseObject, error) {
	p, pr, code := h.signedIn(ctx)
	if pr != nil {
		return api.PasskeyRegistrationOptionsdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: *pr}, nil
	}
	id, opts, err := h.Identity.BeginPasskeyRegistration(ctx, p)
	if code, pb := h.passkeyProblem(ctx, err); code != 0 {
		return api.PasskeyRegistrationOptionsdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: pb}, nil
	} else if err != nil {
		return nil, err
	}
	var o map[string]any
	if err := json.Unmarshal(opts, &o); err != nil {
		return nil, err
	}
	return api.PasskeyRegistrationOptions200JSONResponse{Ceremony: id, Options: o}, nil
}

func (h *handlers) RegisterPasskey(ctx context.Context, req api.RegisterPasskeyRequestObject) (api.RegisterPasskeyResponseObject, error) {
	p, pr, code := h.signedIn(ctx)
	if pr != nil {
		return api.RegisterPasskeydefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: *pr}, nil
	}
	cred, err := json.Marshal(req.Body.Credential)
	if err != nil {
		return nil, err
	}
	name := ""
	if req.Body.Name != nil {
		name = *req.Body.Name
	}
	err = h.Identity.FinishPasskeyRegistration(ctx, metaFrom(ctx), p, req.Body.Ceremony, name, cred)
	if code, pb := h.passkeyProblem(ctx, err); code != 0 {
		return api.RegisterPasskeydefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: pb}, nil
	} else if err != nil {
		return nil, err
	}
	return api.RegisterPasskey201Response{}, nil
}

func (h *handlers) ListMyPasskeys(ctx context.Context, _ api.ListMyPasskeysRequestObject) (api.ListMyPasskeysResponseObject, error) {
	p, pr, code := h.signedIn(ctx)
	if pr != nil {
		return api.ListMyPasskeysdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: *pr}, nil
	}
	rows, err := h.Identity.Passkeys(ctx, p)
	if err != nil {
		return nil, err
	}
	items := make([]api.Passkey, len(rows))
	for i, r := range rows {
		items[i] = api.Passkey{Id: base64.RawURLEncoding.EncodeToString(r.CredentialID), Name: r.Name, CreatedAt: r.CreatedAt, LastUsedAt: r.LastUsedAt}
	}
	return api.ListMyPasskeys200JSONResponse{Items: items}, nil
}

func (h *handlers) DeleteMyPasskey(ctx context.Context, req api.DeleteMyPasskeyRequestObject) (api.DeleteMyPasskeyResponseObject, error) {
	p, pr, code := h.signedIn(ctx)
	if pr != nil {
		return api.DeleteMyPasskeydefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: *pr}, nil
	}
	id, err := base64.RawURLEncoding.DecodeString(req.Passkey)
	if err != nil {
		return api.DeleteMyPasskeydefaultApplicationProblemPlusJSONResponse{StatusCode: 404, Body: h.prob(ctx, 404, "not_found", "Not found.")}, nil
	}
	err = h.Identity.DeletePasskey(ctx, metaFrom(ctx), p, id)
	if code, pb := h.passkeyProblem(ctx, err); code != 0 {
		return api.DeleteMyPasskeydefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: pb}, nil
	} else if err != nil {
		return nil, err
	}
	return api.DeleteMyPasskey204Response{}, nil
}

func (h *handlers) PasskeyLoginOptions(ctx context.Context, _ api.PasskeyLoginOptionsRequestObject) (api.PasskeyLoginOptionsResponseObject, error) {
	id, opts, err := h.Identity.BeginPasskeyLogin(ctx, metaFrom(ctx))
	if code, pb := h.passkeyProblem(ctx, err); code != 0 {
		return api.PasskeyLoginOptionsdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: pb}, nil
	} else if err != nil {
		return nil, err
	}
	var o map[string]any
	if err := json.Unmarshal(opts, &o); err != nil {
		return nil, err
	}
	return api.PasskeyLoginOptions200JSONResponse{Ceremony: id, Options: o}, nil
}

func (h *handlers) PasskeyLogin(ctx context.Context, req api.PasskeyLoginRequestObject) (api.PasskeyLoginResponseObject, error) {
	cred, err := json.Marshal(req.Body.Credential)
	if err != nil {
		return nil, err
	}
	res, err := h.Identity.FinishPasskeyLogin(ctx, metaFrom(ctx), req.Body.Ceremony, cred)
	if code, pb := h.passkeyProblem(ctx, err); code != 0 {
		return api.PasskeyLogindefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: pb}, nil
	} else if err != nil {
		return nil, err
	}
	cookie := h.Sec.sessionCookie(res.Secret, res.ExpiresAt)
	return api.PasskeyLogin200JSONResponse{Body: me(res), Headers: api.PasskeyLogin200ResponseHeaders{SetCookie: &cookie}}, nil
}

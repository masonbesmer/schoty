package httpserver

import (
	"context"
	"errors"

	"schoty/internal/api"
	"schoty/internal/identity"
)

const totpIssuer = "Schoty"

func (h *handlers) mfaProblem(ctx context.Context, err error) (int, api.Problem) {
	switch {
	case errors.Is(err, identity.ErrRecentAuthRequired):
		return 403, h.prob(ctx, 403, "recent_auth_required", "Confirm your password to continue.")
	case errors.Is(err, identity.ErrInvalidCode):
		return 400, h.prob(ctx, 400, "invalid_code", "That code is not valid.")
	case errors.Is(err, identity.ErrTOTPState):
		return 409, h.prob(ctx, 409, "totp_state", "Two-step verification is not in the expected state.")
	case errors.Is(err, identity.ErrNotMFAPending):
		return 409, h.prob(ctx, 409, "mfa_not_pending", "No second factor is pending for this session.")
	case errors.Is(err, identity.ErrSecondFactorRequired):
		return 403, h.prob(ctx, 403, "second_factor_required", "Sign out and sign in again with your passkey, or with your password and authenticator code, to change your sign-in methods.")
	case errors.Is(err, identity.ErrNoMasterKey):
		return 503, h.prob(ctx, 503, "master_key_missing", "Two-step verification is unavailable: server master key not configured.")
	}
	return h.identityProblem(ctx, err)
}

func (h *handlers) Reauthenticate(ctx context.Context, req api.ReauthenticateRequestObject) (api.ReauthenticateResponseObject, error) {
	p, pr, code := h.signedIn(ctx)
	if pr != nil {
		return api.ReauthenticatedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: *pr}, nil
	}
	err := h.Identity.Reauthenticate(ctx, metaFrom(ctx), p, req.Body.Password)
	if code, pb := h.mfaProblem(ctx, err); code != 0 {
		if pb.Code == "invalid_credentials" { // the prompt asks for no email (QA A01-4)
			pb.Title = "Incorrect password."
		}
		return api.ReauthenticatedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: pb}, nil
	} else if err != nil {
		return nil, err
	}
	return api.Reauthenticate204Response{}, nil
}

func (h *handlers) BeginTotp(ctx context.Context, _ api.BeginTotpRequestObject) (api.BeginTotpResponseObject, error) {
	p, pr, code := h.signedIn(ctx)
	if pr != nil {
		return api.BeginTotpdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: *pr}, nil
	}
	e, err := h.Identity.BeginTOTP(ctx, metaFrom(ctx), p, totpIssuer)
	if code, pb := h.mfaProblem(ctx, err); code != 0 {
		return api.BeginTotpdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: pb}, nil
	} else if err != nil {
		return nil, err
	}
	return api.BeginTotp201JSONResponse{Secret: e.Secret, OtpauthUri: e.OTPAuthURI}, nil
}

func (h *handlers) ConfirmTotp(ctx context.Context, req api.ConfirmTotpRequestObject) (api.ConfirmTotpResponseObject, error) {
	p, pr, code := h.signedIn(ctx)
	if pr != nil {
		return api.ConfirmTotpdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: *pr}, nil
	}
	codes, err := h.Identity.ConfirmTOTP(ctx, metaFrom(ctx), p, req.Body.Code)
	if code, pb := h.mfaProblem(ctx, err); code != 0 {
		return api.ConfirmTotpdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: pb}, nil
	} else if err != nil {
		return nil, err
	}
	return api.ConfirmTotp200JSONResponse{RecoveryCodes: codes}, nil
}

func (h *handlers) DisableTotp(ctx context.Context, _ api.DisableTotpRequestObject) (api.DisableTotpResponseObject, error) {
	p, pr, code := h.signedIn(ctx)
	if pr != nil {
		return api.DisableTotpdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: *pr}, nil
	}
	err := h.Identity.DisableTOTP(ctx, metaFrom(ctx), p)
	if code, pb := h.mfaProblem(ctx, err); code != 0 {
		return api.DisableTotpdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: pb}, nil
	} else if err != nil {
		return nil, err
	}
	return api.DisableTotp204Response{}, nil
}

// pending returns the MFA-pending principal (these endpoints accept only such sessions).
func (h *handlers) pending(ctx context.Context) (identity.Principal, *api.Problem) {
	p, ok := principalFrom(ctx)
	if !ok {
		pr := h.prob(ctx, 401, "unauthenticated", "Sign in first.")
		return p, &pr
	}
	return p, nil
}

func (h *handlers) VerifyTotp(ctx context.Context, req api.VerifyTotpRequestObject) (api.VerifyTotpResponseObject, error) {
	p, pr := h.pending(ctx)
	if pr != nil {
		return api.VerifyTotpdefaultApplicationProblemPlusJSONResponse{StatusCode: 401, Body: *pr}, nil
	}
	res, err := h.Identity.VerifySecondFactor(ctx, metaFrom(ctx), p, req.Body.Code, "")
	if code, pb := h.mfaProblem(ctx, err); code != 0 {
		return api.VerifyTotpdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: pb}, nil
	} else if err != nil {
		return nil, err
	}
	cookie := h.Sec.sessionCookie(res.Secret, res.ExpiresAt)
	return api.VerifyTotp200JSONResponse{Body: me(res), Headers: api.VerifyTotp200ResponseHeaders{SetCookie: &cookie}}, nil
}

func (h *handlers) UseRecoveryCode(ctx context.Context, req api.UseRecoveryCodeRequestObject) (api.UseRecoveryCodeResponseObject, error) {
	p, pr := h.pending(ctx)
	if pr != nil {
		return api.UseRecoveryCodedefaultApplicationProblemPlusJSONResponse{StatusCode: 401, Body: *pr}, nil
	}
	if req.Body.Code == "" {
		return api.UseRecoveryCodedefaultApplicationProblemPlusJSONResponse{StatusCode: 400, Body: h.prob(ctx, 400, "invalid_code", "That code is not valid.")}, nil
	}
	res, err := h.Identity.VerifySecondFactor(ctx, metaFrom(ctx), p, "", req.Body.Code)
	if code, pb := h.mfaProblem(ctx, err); code != 0 {
		return api.UseRecoveryCodedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: pb}, nil
	} else if err != nil {
		return nil, err
	}
	cookie := h.Sec.sessionCookie(res.Secret, res.ExpiresAt)
	return api.UseRecoveryCode200JSONResponse{Body: me(res), Headers: api.UseRecoveryCode200ResponseHeaders{SetCookie: &cookie}}, nil
}

func (h *handlers) GetTotpStatus(ctx context.Context, _ api.GetTotpStatusRequestObject) (api.GetTotpStatusResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.GetTotpStatusdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	enabled, err := h.Identity.TOTPEnabled(ctx, p)
	if err != nil {
		return nil, err
	}
	return api.GetTotpStatus200JSONResponse{Enabled: enabled}, nil
}

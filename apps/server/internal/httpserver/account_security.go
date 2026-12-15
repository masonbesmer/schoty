package httpserver

import (
	"context"
	"encoding/base64"
	"strings"
	"unicode/utf8"

	"schoty/internal/api"
	"schoty/internal/identity"
)

// Recovery codes, passkey names and signing out other sessions (ADR 0102).

func (h *handlers) GetMyRecoveryCodes(ctx context.Context, _ api.GetMyRecoveryCodesRequestObject) (api.GetMyRecoveryCodesResponseObject, error) {
	p, pr, code := h.signedIn(ctx)
	if pr != nil {
		return api.GetMyRecoveryCodesdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: *pr}, nil
	}
	n, err := h.Identity.RecoveryCodesLeft(ctx, p)
	if err != nil {
		return nil, err
	}
	return api.GetMyRecoveryCodes200JSONResponse{Remaining: n}, nil
}

func (h *handlers) RegenerateMyRecoveryCodes(ctx context.Context, _ api.RegenerateMyRecoveryCodesRequestObject) (api.RegenerateMyRecoveryCodesResponseObject, error) {
	p, pr, code := h.signedIn(ctx)
	if pr != nil {
		return api.RegenerateMyRecoveryCodesdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: *pr}, nil
	}
	codes, err := h.Identity.RegenerateRecoveryCodes(ctx, metaFrom(ctx), p)
	if code, pb := h.mfaProblem(ctx, err); code != 0 {
		return api.RegenerateMyRecoveryCodesdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: pb}, nil
	} else if err != nil {
		return nil, err
	}
	return api.RegenerateMyRecoveryCodes200JSONResponse{RecoveryCodes: codes}, nil
}

func (h *handlers) RenameMyPasskey(ctx context.Context, req api.RenameMyPasskeyRequestObject) (api.RenameMyPasskeyResponseObject, error) {
	p, pr, code := h.signedIn(ctx)
	if pr != nil {
		return api.RenameMyPasskeydefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: *pr}, nil
	}
	id, err := base64.RawURLEncoding.DecodeString(req.Passkey)
	if err != nil {
		return api.RenameMyPasskeydefaultApplicationProblemPlusJSONResponse{StatusCode: 404, Body: h.prob(ctx, 404, "not_found", "Not found.")}, nil
	}
	// A rename needs a name of 1 to 100 characters; a missing, null or blank one must not wipe the label
	// (QA A02-10, A02-15).
	if req.Body.Name == nil || identity.Blank(*req.Body.Name) || utf8.RuneCountInString(strings.TrimSpace(*req.Body.Name)) > 100 {
		msg := "Enter a name of 1 to 100 characters."
		return api.RenameMyPasskeydefaultApplicationProblemPlusJSONResponse{StatusCode: 422, Body: h.prob(ctx, 422, "validation_failed", "Invalid input.",
			api.FieldError{Field: "name", Code: "invalid", Message: &msg})}, nil
	}
	err = h.Identity.RenamePasskey(ctx, metaFrom(ctx), p, id, *req.Body.Name)
	if code, pb := h.passkeyProblem(ctx, err); code != 0 {
		return api.RenameMyPasskeydefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: pb}, nil
	} else if err != nil {
		return nil, err
	}
	return api.RenameMyPasskey204Response{}, nil
}

func (h *handlers) RevokeMyOtherSessions(ctx context.Context, _ api.RevokeMyOtherSessionsRequestObject) (api.RevokeMyOtherSessionsResponseObject, error) {
	p, pr, code := h.signedIn(ctx)
	if pr != nil {
		return api.RevokeMyOtherSessionsdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: *pr}, nil
	}
	n, err := h.Identity.RevokeOtherSessions(ctx, metaFrom(ctx), p)
	if err != nil {
		return nil, err
	}
	return api.RevokeMyOtherSessions200JSONResponse{Revoked: n}, nil
}

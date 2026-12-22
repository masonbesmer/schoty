package httpserver

import (
	"context"

	"schoty/internal/api"
)

func (h *handlers) DuplicateSavedView(ctx context.Context, req api.DuplicateSavedViewRequestObject) (api.DuplicateSavedViewResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.DuplicateSavedViewdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	view, err := h.tenancy.DuplicateSavedView(ctx, p.UserID, req.Workspace, req.View, tenancyMeta(ctx), req.Params.IdempotencyKey)
	if code, problem := h.fieldsProblem(ctx, err, "Check the view fields."); code != 0 {
		return api.DuplicateSavedViewdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.DuplicateSavedView201JSONResponse{Body: view, Headers: api.DuplicateSavedView201ResponseHeaders{ETag: versionTag(view.Version)}}, nil
}

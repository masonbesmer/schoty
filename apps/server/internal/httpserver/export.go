package httpserver

import (
	"context"
	"io"
	"time"

	"schoty/internal/api"
)

func (h *handlers) ExportWorkspace(ctx context.Context, req api.ExportWorkspaceRequestObject) (api.ExportWorkspaceResponseObject, error) {
	p, pr, status := h.recentlySignedIn(ctx)
	if pr != nil {
		return api.ExportWorkspacedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *pr}, nil
	}
	if f := req.Params.Format; f != nil && !f.Valid() {
		msg := "Use ndjson or archive."
		return api.ExportWorkspacedefaultApplicationProblemPlusJSONResponse{StatusCode: 422, Body: h.prob(ctx, 422, "validation_failed", "Choose a supported export format.",
			api.FieldError{Field: "format", Code: "invalid", Message: &msg})}, nil
	}
	archive := req.Params.Format != nil && *req.Params.Format == "archive"
	begin := h.tenancy.BeginExport
	if archive {
		begin = h.tenancy.BeginArchiveExport
	}
	slug, stream, err := begin(ctx, p.UserID, req.Workspace, tenancyMeta(ctx), h.Version)
	if code, pb := h.tenancyProblem(ctx, err); code != 0 {
		return api.ExportWorkspacedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: pb}, nil
	} else if err != nil {
		return nil, err
	}
	// Headers are sent before the snapshot is read; a failure mid-stream closes the
	// connection, and the missing footer line marks the export incomplete.
	r, w := io.Pipe()
	go func() {
		err := stream(ctx, w)
		if err != nil {
			h.Log.Log(ctx, failureLevel(ctx, err), "workspace export failed", "err", err, "request_id", RequestID(ctx))
		}
		_ = w.CloseWithError(err)
	}()
	base := "attachment; filename=\"schoty-" + slug + "-" + time.Now().UTC().Format("20060102T150405Z")
	if archive {
		name := base + ".zip\""
		return api.ExportWorkspace200ApplicationzipResponse{Body: r, Headers: api.ExportWorkspace200ResponseHeaders{ContentDisposition: &name}}, nil
	}
	name := base + ".ndjson\""
	return api.ExportWorkspace200ApplicationxNdjsonResponse{Body: r, Headers: api.ExportWorkspace200ResponseHeaders{ContentDisposition: &name}}, nil
}

func (h *handlers) GetWorkspaceUsage(ctx context.Context, req api.GetWorkspaceUsageRequestObject) (api.GetWorkspaceUsageResponseObject, error) {
	p, pr, status := h.signedIn(ctx)
	if pr != nil {
		return api.GetWorkspaceUsagedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *pr}, nil
	}
	u, err := h.tenancy.WorkspaceUsage(ctx, p.UserID, req.Workspace)
	if code, pb := h.tenancyProblem(ctx, err); code != 0 {
		return api.GetWorkspaceUsagedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: pb}, nil
	} else if err != nil {
		return nil, err
	}
	return api.GetWorkspaceUsage200JSONResponse{AttachmentBytes: u.AttachmentBytes, AttachmentQuotaBytes: u.QuotaBytes,
		AttachmentMaxFileBytes: u.MaxFileBytes}, nil
}

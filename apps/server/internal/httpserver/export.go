package httpserver

import (
	"context"
	"io"
	"time"

	"schoty/internal/api"
)

func (h *handlers) ExportOrganization(ctx context.Context, req api.ExportOrganizationRequestObject) (api.ExportOrganizationResponseObject, error) {
	p, pr, status := h.signedIn(ctx)
	if pr != nil {
		return api.ExportOrganizationdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *pr}, nil
	}
	if err := h.Identity.RequireRecentAuth(p); err != nil {
		code, pb := h.tenancyProblem(ctx, err)
		return api.ExportOrganizationdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: pb}, nil
	}
	archive := req.Params.Format != nil && *req.Params.Format == "archive"
	begin := h.tenancy.BeginExport
	if archive {
		begin = h.tenancy.BeginArchiveExport
	}
	stream, err := begin(ctx, p.UserID, req.Org, tenancyMeta(ctx), h.Version)
	if code, pb := h.tenancyProblem(ctx, err); code != 0 {
		return api.ExportOrganizationdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: pb}, nil
	} else if err != nil {
		return nil, err
	}
	// Headers are sent before the snapshot is read; a failure mid-stream closes the
	// connection, and the missing footer line marks the export incomplete.
	r, w := io.Pipe()
	go func() {
		err := stream(ctx, w)
		if err != nil {
			h.Log.Error("organization export failed", "err", err, "request_id", RequestID(ctx))
		}
		_ = w.CloseWithError(err)
	}()
	base := "attachment; filename=\"schoty-export-" + time.Now().UTC().Format("20060102T150405Z")
	if archive {
		name := base + ".zip\""
		return api.ExportOrganization200ApplicationzipResponse{Body: r, Headers: api.ExportOrganization200ResponseHeaders{ContentDisposition: &name}}, nil
	}
	name := base + ".ndjson\""
	return api.ExportOrganization200ApplicationxNdjsonResponse{Body: r, Headers: api.ExportOrganization200ResponseHeaders{ContentDisposition: &name}}, nil
}

func (h *handlers) GetOrganizationUsage(ctx context.Context, req api.GetOrganizationUsageRequestObject) (api.GetOrganizationUsageResponseObject, error) {
	p, pr, status := h.signedIn(ctx)
	if pr != nil {
		return api.GetOrganizationUsagedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *pr}, nil
	}
	u, err := h.tenancy.OrganizationUsage(ctx, p.UserID, req.Org)
	if code, pb := h.tenancyProblem(ctx, err); code != 0 {
		return api.GetOrganizationUsagedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: pb}, nil
	} else if err != nil {
		return nil, err
	}
	return api.GetOrganizationUsage200JSONResponse{AttachmentBytes: u.AttachmentBytes, AttachmentQuotaBytes: u.QuotaBytes,
		AttachmentMaxFileBytes: u.MaxFileBytes}, nil
}

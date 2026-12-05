package httpserver

import (
	"archive/zip"
	"context"
	"errors"
	"io"
	"os"
	"strings"

	"schoty/internal/api"
	"schoty/internal/tenancy"
)

// DefaultImportMaxBytes bounds an uploaded organization archive (SCHOTY_IMPORT_MAX_BYTES).
const DefaultImportMaxBytes = 2 << 30

func (h *handlers) ImportOrganization(ctx context.Context, req api.ImportOrganizationRequestObject) (api.ImportOrganizationResponseObject, error) {
	fail := func(code int, p api.Problem) (api.ImportOrganizationResponseObject, error) {
		return api.ImportOrganizationdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: p}, nil
	}
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return fail(status, *problem)
	}
	if err := h.Identity.RequireRecentAuth(p); err != nil {
		code, pb := h.tenancyProblem(ctx, err)
		return fail(code, pb)
	}
	// Only instance administrators import; refuse everyone else before reading the upload.
	if ok, err := h.tenancy.IsInstanceAdmin(ctx, p.UserID); err != nil {
		return nil, err
	} else if !ok {
		return fail(403, h.prob(ctx, 403, "forbidden", "Only instance administrators can import organizations."))
	}
	limit := h.ImportMaxBytes
	if limit <= 0 {
		limit = DefaultImportMaxBytes
	}
	tmp, err := os.CreateTemp("", "schoty-import-*.zip")
	if err != nil {
		return nil, err
	}
	defer func() { tmp.Close(); os.Remove(tmp.Name()) }()
	n, err := io.Copy(tmp, io.LimitReader(req.Body, limit+1))
	if err != nil {
		return fail(400, h.prob(ctx, 400, "upload_failed", "The upload did not complete."))
	}
	if n > limit {
		return fail(413, h.prob(ctx, 413, "archive_too_large", "The archive is larger than this server accepts (SCHOTY_IMPORT_MAX_BYTES)."))
	}
	archive, err := zip.NewReader(tmp, n)
	if err != nil {
		return fail(422, h.prob(ctx, 422, "invalid_archive", "The upload is not a Schoty organization archive."))
	}
	result, err := h.tenancy.ImportOrganization(ctx, p.UserID, tenancyMeta(ctx), archive, req.Params.Slug, req.Params.Name, limit)
	switch {
	case errors.Is(err, tenancy.ErrImportArchive):
		pb := h.prob(ctx, 422, "invalid_archive", "The archive cannot be imported.")
		detail := strings.TrimPrefix(err.Error(), tenancy.ErrImportArchive.Error()+": ")
		pb.Detail = &detail
		return fail(422, pb)
	case errors.Is(err, tenancy.ErrAttachmentQuota):
		return fail(413, h.prob(ctx, 413, "quota_exceeded", "The archive's attachments exceed this server's limits."))
	case err != nil:
		if code, pb := h.tenancyProblem(ctx, err); code != 0 {
			return fail(code, pb)
		}
		return nil, err
	}
	out := api.OrganizationImport{Organization: organizationValue(result.Organization, p), Rows: result.Rows, MatchedMembers: result.MatchedMembers,
		CreatedAccounts: []struct {
			DisplayName string `json:"displayName"`
			Email       string `json:"email"`
		}{}}
	for _, a := range result.CreatedAccounts {
		out.CreatedAccounts = append(out.CreatedAccounts, struct {
			DisplayName string `json:"displayName"`
			Email       string `json:"email"`
		}{a.DisplayName, a.Email})
	}
	return api.ImportOrganization201JSONResponse(out), nil
}

func (h *handlers) ExportIssueMarkdown(ctx context.Context, req api.ExportIssueMarkdownRequestObject) (api.ExportIssueMarkdownResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ExportIssueMarkdowndefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	key, text, err := h.tenancy.IssueMarkdown(ctx, p.UserID, req.Org, req.Issue)
	if code, pb := h.fieldProblem(ctx, err); code != 0 {
		return api.ExportIssueMarkdowndefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: pb}, nil
	} else if err != nil {
		return nil, err
	}
	name := "attachment; filename=\"" + key + ".md\""
	return api.ExportIssueMarkdown200TextmarkdownResponse{Body: strings.NewReader(text), Headers: api.ExportIssueMarkdown200ResponseHeaders{ContentDisposition: &name}, ContentLength: int64(len(text))}, nil
}

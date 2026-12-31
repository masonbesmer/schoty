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

// DefaultImportMaxBytes bounds an uploaded workspace archive (SCHOTY_IMPORT_MAX_BYTES).
const DefaultImportMaxBytes = 2 << 30

func (h *handlers) ImportWorkspace(ctx context.Context, req api.ImportWorkspaceRequestObject) (api.ImportWorkspaceResponseObject, error) {
	fail := func(code int, p api.Problem) (api.ImportWorkspaceResponseObject, error) {
		return api.ImportWorkspacedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: p}, nil
	}
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return fail(status, *problem)
	}
	// Only instance administrators import; refuse everyone else before reading the upload.
	if ok, err := h.tenancy.IsInstanceAdmin(ctx, p.UserID); err != nil {
		return nil, err
	} else if !ok {
		return fail(403, h.prob(ctx, 403, "forbidden", "Only instance administrators can import workspaces."))
	}
	if err := h.Identity.RequireRecentAuth(p); err != nil {
		code, pb := h.tenancyProblem(ctx, err)
		return fail(code, pb)
	}
	if req.Params.ProgressKey != nil && !tenancy.ValidProgressKey(*req.Params.ProgressKey) {
		return fail(400, progressKeyProblem(h.prob(ctx, 400, "bad_request", "Malformed request.")))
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
		return fail(422, h.prob(ctx, 422, "invalid_archive", "The file is not a Schoty workspace archive. Use the ZIP file from Settings › Data › Download archive."))
	}
	result, err := h.tenancy.ImportWorkspace(ctx, p.UserID, tenancyMeta(ctx), archive, req.Params.Slug, req.Params.Name, limit, req.Params.ProgressKey)
	var refused tenancy.ImportArchiveError
	switch {
	case errors.As(err, &refused):
		h.Log.InfoContext(ctx, "workspace import refused", "err", err, "request_id", RequestID(ctx))
		pb := h.prob(ctx, 422, "invalid_archive", "The archive cannot be imported.")
		pb.Detail = &refused.Detail
		return fail(422, pb)
	case errors.Is(err, tenancy.ErrAttachmentQuota):
		return fail(413, h.prob(ctx, 413, "quota_exceeded", "The archive's attachments exceed this server's limits."))
	case err != nil:
		if code, pb := h.tenancyProblem(ctx, err); code != 0 {
			return fail(code, pb)
		}
		return nil, err
	}
	matched := make([]api.ImportedMember, 0, len(result.MatchedAccounts))
	for _, a := range result.MatchedAccounts {
		member := api.ImportedMember{Email: a.Email, DisplayName: a.DisplayName, Active: a.Active}
		if a.Role != "" {
			member.Role = new(api.WorkspaceRole(a.Role))
		}
		matched = append(matched, member)
	}
	out := api.WorkspaceImport{Workspace: workspaceValue(result.Workspace, p), Rows: result.Rows, MatchedMembers: result.MatchedMembers,
		MatchedAccounts: &matched, SkippedRows: &result.Skipped,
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
	return api.ImportWorkspace201JSONResponse(out), nil
}

func (h *handlers) GetWorkspaceImportProgress(ctx context.Context, req api.GetWorkspaceImportProgressRequestObject) (api.GetWorkspaceImportProgressResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.GetWorkspaceImportProgressdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.WorkspaceImportProgress(ctx, p.UserID, req.Key)
	if code, pb := h.tenancyProblem(ctx, err); code != 0 {
		return api.GetWorkspaceImportProgressdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: pb}, nil
	} else if err != nil {
		return nil, err
	}
	return api.GetWorkspaceImportProgress200JSONResponse(row), nil
}

func (h *handlers) ExportIssueMarkdown(ctx context.Context, req api.ExportIssueMarkdownRequestObject) (api.ExportIssueMarkdownResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ExportIssueMarkdowndefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	key, text, err := h.tenancy.IssueMarkdown(ctx, p.UserID, req.Workspace, req.Issue)
	if code, pb := h.fieldProblem(ctx, err); code != 0 {
		return api.ExportIssueMarkdowndefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: pb}, nil
	} else if err != nil {
		return nil, err
	}
	name := "attachment; filename=\"" + key + ".md\""
	return api.ExportIssueMarkdown200TextmarkdownResponse{Body: strings.NewReader(text), Headers: api.ExportIssueMarkdown200ResponseHeaders{ContentDisposition: &name}, ContentLength: int64(len(text))}, nil
}

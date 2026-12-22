package httpserver

import (
	"context"
	"errors"
	"fmt"
	"io"
	"math"
	"mime"
	"net/http"
	"slices"
	"strconv"
	"time"

	"schoty/internal/api"
	"schoty/internal/attachment"
	"schoty/internal/tenancy"
)

func (h *handlers) collaborationProblem(ctx context.Context, err error) (int, api.Problem) {
	var pending tenancy.PendingUploadsError
	var field tenancy.IssueFieldError
	switch {
	case errors.Is(err, tenancy.ErrStorageUnavailable):
		return 503, h.prob(ctx, 503, "storage_unavailable", "Attachment storage is unavailable.")
	case errors.Is(err, tenancy.ErrAttachmentQuota):
		pb := h.prob(ctx, 409, "attachment_quota", "The workspace attachment quota is full.")
		// The space left, so a file that does not fit is not reported as a full quota (A05-8).
		var quota tenancy.AttachmentQuotaError
		if errors.As(err, &quota) {
			detail := fmt.Sprintf("The file does not fit: %s of the workspace's %s attachment quota is left.", byteSize(quota.Free), byteSize(quota.Quota))
			pb.Detail = &detail
		}
		return 409, pb
	case errors.As(err, &pending):
		wait := max(time.Second, time.Until(pending.Free))
		retryAfter(ctx, wait)
		pb := h.prob(ctx, 429, "too_many_pending_uploads", "Too many unfinished uploads. Finish or delete them, or wait for them to expire.")
		detail := fmt.Sprintf("You have %d unfinished uploads in this workspace. The first expires in %d minutes.", tenancy.MaxPendingAttachments, int(math.Ceil(wait.Minutes())))
		pb.Detail = &detail
		return 429, pb
	case errors.Is(err, tenancy.ErrAttachmentState), errors.Is(err, attachment.ErrBusy):
		return 409, h.prob(ctx, 409, "attachment_state_conflict", "The attachment is in a different upload state.")
	case errors.Is(err, attachment.ErrInvalidBytes):
		return 422, h.prob(ctx, 422, "attachment_content_mismatch", "The upload does not match the reserved size and checksum.")
	case errors.As(err, &field) && slices.Contains([]string{"name", "byteSize", "sha256"}, field.Field):
		return h.fieldsProblem(ctx, err, "Check the file.")
	case field.Field == "body":
		return h.fieldsProblem(ctx, err, "Check the comment.")
	default:
		return h.issueProblem(ctx, err)
	}
}

type privateAttachmentDownload struct {
	file        io.ReadCloser
	size        int64
	name, media string
	inline      bool
}

func (d privateAttachmentDownload) VisitDownloadIssueAttachmentResponse(w http.ResponseWriter) error {
	defer d.file.Close()
	disposition := "attachment"
	if d.inline {
		disposition = "inline"
	}
	w.Header().Set("Content-Type", d.media)
	w.Header().Set("Content-Disposition", mime.FormatMediaType(disposition, map[string]string{"filename": d.name}))
	w.Header().Set("Content-Length", strconv.FormatInt(d.size, 10))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.Header().Set("Cache-Control", "private, no-store")
	w.WriteHeader(http.StatusOK)
	_, err := io.Copy(w, d.file)
	return err
}

func (h *handlers) DownloadIssueAttachment(ctx context.Context, req api.DownloadIssueAttachmentRequestObject) (api.DownloadIssueAttachmentResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.DownloadIssueAttachmentdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, file, err := h.tenancy.OpenIssueAttachment(ctx, p.UserID, req.Workspace, req.Issue, req.Attachment)
	if status, problem := h.collaborationProblem(ctx, err); status != 0 {
		return api.DownloadIssueAttachmentdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	media := "application/octet-stream"
	if req.Params.Inline != nil && *req.Params.Inline && row.MediaType != nil {
		switch *row.MediaType {
		case "image/gif", "image/png", "image/jpeg":
			media = *row.MediaType
		}
	}
	return privateAttachmentDownload{file: file, size: row.ByteSize, name: row.Name, media: media, inline: media != "application/octet-stream"}, nil
}

func newestFirst[T ~string](order *T) bool { return order != nil && *order == "newest" }

func (h *handlers) ListIssueComments(ctx context.Context, req api.ListIssueCommentsRequestObject) (api.ListIssueCommentsResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ListIssueCommentsdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.ListIssueComments(ctx, p.UserID, req.Workspace, req.Issue, req.Params.ParentId, newestFirst(req.Params.Order), req.Params.Cursor, pageLimit(req.Params.Limit))
	if status, problem := h.collaborationProblem(ctx, err); status != 0 {
		return api.ListIssueCommentsdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.ListIssueComments200JSONResponse(row), nil
}

func (h *handlers) CreateIssueComment(ctx context.Context, req api.CreateIssueCommentRequestObject) (api.CreateIssueCommentResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.CreateIssueCommentdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.CreateIssueComment(ctx, p.UserID, req.Workspace, req.Issue, tenancyMeta(ctx), req.Params.IfMatch, req.Params.IdempotencyKey, *req.Body)
	if status, problem := h.collaborationProblem(ctx, err); status != 0 {
		return api.CreateIssueCommentdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.CreateIssueComment201JSONResponse{Body: row, Headers: api.CreateIssueComment201ResponseHeaders{ETag: versionTag(row.Version)}}, nil
}

func (h *handlers) UpdateIssueComment(ctx context.Context, req api.UpdateIssueCommentRequestObject) (api.UpdateIssueCommentResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.UpdateIssueCommentdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.ChangeIssueComment(ctx, p.UserID, req.Workspace, req.Issue, req.Comment, tenancyMeta(ctx), req.Params.IfMatch, &req.Body.Body)
	if status, problem := h.collaborationProblem(ctx, err); status != 0 {
		return api.UpdateIssueCommentdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.UpdateIssueComment200JSONResponse{Body: row, Headers: api.UpdateIssueComment200ResponseHeaders{ETag: versionTag(row.Version)}}, nil
}

func (h *handlers) DeleteIssueComment(ctx context.Context, req api.DeleteIssueCommentRequestObject) (api.DeleteIssueCommentResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.DeleteIssueCommentdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.ChangeIssueComment(ctx, p.UserID, req.Workspace, req.Issue, req.Comment, tenancyMeta(ctx), req.Params.IfMatch, nil)
	if status, problem := h.collaborationProblem(ctx, err); status != 0 {
		return api.DeleteIssueCommentdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.DeleteIssueComment204Response{Headers: api.DeleteIssueComment204ResponseHeaders{ETag: versionTag(row.Version)}}, nil
}

func (h *handlers) ListIssueActivity(ctx context.Context, req api.ListIssueActivityRequestObject) (api.ListIssueActivityResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ListIssueActivitydefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.ListIssueActivity(ctx, p.UserID, req.Workspace, req.Issue, newestFirst(req.Params.Order), req.Params.Cursor, pageLimit(req.Params.Limit))
	if status, problem := h.collaborationProblem(ctx, err); status != 0 {
		return api.ListIssueActivitydefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.ListIssueActivity200JSONResponse(row), nil
}

func (h *handlers) ListIssueAttachments(ctx context.Context, req api.ListIssueAttachmentsRequestObject) (api.ListIssueAttachmentsResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ListIssueAttachmentsdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.ListIssueAttachments(ctx, p.UserID, req.Workspace, req.Issue, req.Params.Unfinished != nil && *req.Params.Unfinished, req.Params.Cursor, pageLimit(req.Params.Limit))
	if status, problem := h.collaborationProblem(ctx, err); status != 0 {
		return api.ListIssueAttachmentsdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.ListIssueAttachments200JSONResponse(row), nil
}

func (h *handlers) InitiateIssueAttachment(ctx context.Context, req api.InitiateIssueAttachmentRequestObject) (api.InitiateIssueAttachmentResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.InitiateIssueAttachmentdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.InitiateIssueAttachment(ctx, p.UserID, req.Workspace, req.Issue, tenancyMeta(ctx), req.Params.IfMatch, req.Params.IdempotencyKey, *req.Body)
	if status, problem := h.collaborationProblem(ctx, err); status != 0 {
		return api.InitiateIssueAttachmentdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.InitiateIssueAttachment201JSONResponse{Body: row, Headers: api.InitiateIssueAttachment201ResponseHeaders{ETag: versionTag(row.Version)}}, nil
}

func (h *handlers) GetIssueAttachment(ctx context.Context, req api.GetIssueAttachmentRequestObject) (api.GetIssueAttachmentResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.GetIssueAttachmentdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.GetIssueAttachment(ctx, p.UserID, req.Workspace, req.Issue, req.Attachment)
	if status, problem := h.collaborationProblem(ctx, err); status != 0 {
		return api.GetIssueAttachmentdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.GetIssueAttachment200JSONResponse{Body: row, Headers: api.GetIssueAttachment200ResponseHeaders{ETag: versionTag(row.Version)}}, nil
}

func (h *handlers) UploadIssueAttachment(ctx context.Context, req api.UploadIssueAttachmentRequestObject) (api.UploadIssueAttachmentResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.UploadIssueAttachmentdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.UploadIssueAttachment(ctx, p.UserID, req.Workspace, req.Issue, req.Attachment, tenancyMeta(ctx), req.Params.IfMatch, req.Body)
	if status, problem := h.collaborationProblem(ctx, err); status != 0 {
		return api.UploadIssueAttachmentdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.UploadIssueAttachment200JSONResponse{Body: row, Headers: api.UploadIssueAttachment200ResponseHeaders{ETag: versionTag(row.Version)}}, nil
}

func (h *handlers) CompleteIssueAttachment(ctx context.Context, req api.CompleteIssueAttachmentRequestObject) (api.CompleteIssueAttachmentResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.CompleteIssueAttachmentdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.FinishIssueAttachment(ctx, p.UserID, req.Workspace, req.Issue, req.Attachment, tenancyMeta(ctx), req.Params.IfMatch, req.Params.IdempotencyKey, false)
	if status, problem := h.collaborationProblem(ctx, err); status != 0 {
		return api.CompleteIssueAttachmentdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.CompleteIssueAttachment200JSONResponse{Body: row, Headers: api.CompleteIssueAttachment200ResponseHeaders{ETag: versionTag(row.Version)}}, nil
}

func (h *handlers) DeleteIssueAttachment(ctx context.Context, req api.DeleteIssueAttachmentRequestObject) (api.DeleteIssueAttachmentResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.DeleteIssueAttachmentdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.FinishIssueAttachment(ctx, p.UserID, req.Workspace, req.Issue, req.Attachment, tenancyMeta(ctx), req.Params.IfMatch, "", true)
	if status, problem := h.collaborationProblem(ctx, err); status != 0 {
		return api.DeleteIssueAttachmentdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.DeleteIssueAttachment204Response{Headers: api.DeleteIssueAttachment204ResponseHeaders{ETag: versionTag(row.Version)}}, nil
}

// byteSize writes a size in binary units as the web does ("1.5 MB", "300 KB", "12 bytes").
func byteSize(n int64) string {
	format := func(v float64, unit string) string {
		if v == float64(int64(v)) {
			return fmt.Sprintf("%d %s", int64(v), unit)
		}
		return fmt.Sprintf("%.1f %s", v, unit)
	}
	switch {
	case n >= 1<<20:
		return format(float64(n)/(1<<20), "MB")
	case n >= 1<<10:
		return format(float64(n)/(1<<10), "KB")
	default:
		return fmt.Sprintf("%d bytes", n)
	}
}

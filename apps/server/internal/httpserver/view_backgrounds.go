package httpserver

import (
	"context"
	"errors"
	"io"
	"mime/multipart"
	"net/http"
	"os"
	"strconv"

	"schoty/internal/api"
	"schoty/internal/tenancy"
)

// backgroundBodyMaxBytes bounds an upload request: the 5 MiB file plus multipart framing.
const backgroundBodyMaxBytes = tenancy.BackgroundImageMaxBytes + 64<<10

func (h *handlers) backgroundProblem(ctx context.Context, err error) (int, api.Problem) {
	var oversized *http.MaxBytesError
	switch {
	case errors.Is(err, tenancy.ErrBackgroundImageBytes), errors.As(err, &oversized):
		limit := h.tenancy.BackgroundImageLimit()
		size := strconv.FormatInt(limit, 10) + " bytes"
		if limit%(1<<20) == 0 {
			size = strconv.FormatInt(limit>>20, 10) + " MiB"
		}
		return 413, h.prob(ctx, 413, "background_image_too_large", "The background image is larger than "+size+".")
	case errors.Is(err, tenancy.ErrBackgroundImage):
		return 422, h.prob(ctx, 422, "invalid_background_image", "Use a PNG, JPEG or WebP image of at most 4096×4096 pixels.")
	default:
		return h.collaborationProblem(ctx, err)
	}
}

// readBackgroundForm returns the part named file; the body is bounded by limitJSONBody.
func readBackgroundForm(r *multipart.Reader) ([]byte, error) {
	for {
		part, err := r.NextPart()
		if err != nil {
			return nil, err
		}
		if part.FormName() == "file" {
			return io.ReadAll(io.LimitReader(part, tenancy.BackgroundImageMaxBytes+1))
		}
	}
}

func (h *handlers) UploadViewBackgroundImage(ctx context.Context, req api.UploadViewBackgroundImageRequestObject) (api.UploadViewBackgroundImageResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.UploadViewBackgroundImagedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	data, err := readBackgroundForm(req.Body)
	var oversized *http.MaxBytesError
	if err != nil && !errors.As(err, &oversized) {
		return api.UploadViewBackgroundImagedefaultApplicationProblemPlusJSONResponse{StatusCode: 400,
			Body: h.prob(ctx, 400, "bad_request", "Send the image as the multipart/form-data part named file.")}, nil
	}
	if err == nil {
		var row api.SavedView
		row, err = h.tenancy.SetViewBackgroundImage(ctx, p.UserID, req.Workspace, req.View, tenancyMeta(ctx), req.Params.IfMatch, data)
		if err == nil {
			return api.UploadViewBackgroundImage200JSONResponse{Body: row, Headers: api.UploadViewBackgroundImage200ResponseHeaders{ETag: versionTag(row.Version)}}, nil
		}
	}
	if status, problem := h.backgroundProblem(ctx, err); status != 0 {
		return api.UploadViewBackgroundImagedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	}
	return nil, err
}

func (h *handlers) DeleteViewBackgroundImage(ctx context.Context, req api.DeleteViewBackgroundImageRequestObject) (api.DeleteViewBackgroundImageResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.DeleteViewBackgroundImagedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.DeleteViewBackgroundImage(ctx, p.UserID, req.Workspace, req.View, tenancyMeta(ctx), req.Params.IfMatch)
	if status, problem := h.backgroundProblem(ctx, err); status != 0 {
		return api.DeleteViewBackgroundImagedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.DeleteViewBackgroundImage200JSONResponse{Body: row, Headers: api.DeleteViewBackgroundImage200ResponseHeaders{ETag: versionTag(row.Version)}}, nil
}

type backgroundImage struct {
	file        *os.File
	media, etag string
	size        int64
}

func (b backgroundImage) VisitGetViewBackgroundImageResponse(w http.ResponseWriter) error {
	defer b.file.Close()
	w.Header().Set("Content-Type", b.media)
	w.Header().Set("Content-Length", strconv.FormatInt(b.size, 10))
	w.Header().Set("Content-Disposition", "inline")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("ETag", b.etag)
	w.WriteHeader(http.StatusOK)
	_, err := io.Copy(w, b.file)
	return err
}

func (h *handlers) GetViewBackgroundImage(ctx context.Context, req api.GetViewBackgroundImageRequestObject) (api.GetViewBackgroundImageResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.GetViewBackgroundImagedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	media, digest, size, file, err := h.tenancy.OpenViewBackgroundImage(ctx, p.UserID, req.Workspace, req.View)
	if status, problem := h.backgroundProblem(ctx, err); status != 0 {
		return api.GetViewBackgroundImagedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return backgroundImage{file: file, media: media, etag: strconv.Quote(digest), size: size}, nil
}

package httpserver

import (
	"bytes"
	"context"
	"errors"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"strings"
	"unicode"

	"schoty/internal/api"
	"schoty/internal/tenancy"

	"github.com/google/uuid"
)

// csvBodyMaxBytes bounds a CSV import request: the 5 MiB file plus the other form parts.
const csvBodyMaxBytes = tenancy.CSVMaxBytes + 64<<10

func (h *handlers) ExportSavedViewCsv(ctx context.Context, req api.ExportSavedViewCsvRequestObject) (api.ExportSavedViewCsvResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ExportSavedViewCsvdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	data, view, truncated, err := h.tenancy.ExportViewCSV(ctx, p.UserID, req.Workspace, req.View, req.Params.Emails != nil && *req.Params.Emails)
	if code, pb := h.fieldProblem(ctx, err); code != 0 {
		return api.ExportSavedViewCsvdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: pb}, nil
	} else if err != nil {
		return nil, err
	}
	name, flag := mime.FormatMediaType("attachment", map[string]string{"filename": csvFileName(view)}), "false"
	if truncated {
		flag = "true"
	}
	return api.ExportSavedViewCsv200TextcsvResponse{Body: bytes.NewReader(data), ContentLength: int64(len(data)),
		Headers: api.ExportSavedViewCsv200ResponseHeaders{ContentDisposition: &name, XTruncated: &flag}}, nil
}

// csvFileName names a view's export after the view (A08-8): characters that file systems refuse or
// that would end the header value (path separators, quotes, `:*?<>|`, controls) become "-", the
// ends are trimmed of spaces, dots and dashes, and at most 100 characters stay; "view" when
// nothing is left. Non-ASCII names are sent as RFC 2231 `filename*`.
func csvFileName(view string) string {
	var b strings.Builder
	n := 0
	for _, r := range view {
		if n == 100 {
			break
		}
		if unicode.IsControl(r) || strings.ContainsRune(`/\:*?"<>|`, r) || unicode.IsSpace(r) && r != ' ' {
			r = '-'
		}
		b.WriteRune(r)
		n++
	}
	name := strings.Trim(b.String(), " .-")
	if name == "" {
		name = "view"
	}
	return name + ".csv"
}

// readCSVForm reads the multipart parts; the body is already bounded by limitJSONBody.
func readCSVForm(r *multipart.Reader) (tenancy.CSVImportInput, error) {
	var in tenancy.CSVImportInput
	file := false
	for {
		part, err := r.NextPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return in, err
		}
		value, err := io.ReadAll(io.LimitReader(part, tenancy.CSVMaxBytes+1))
		if err != nil {
			return in, err
		}
		text := string(value)
		switch part.FormName() {
		case "file":
			in.File, file = value, true
		case "mapping":
			in.Mapping = &text
		case "fieldMapping":
			in.FieldMapping = &text
		case "preset":
			in.Preset = &text
		case "statusFallback":
			if text != "initial" {
				return in, tenancy.CSVFileError{Code: "invalid_mapping", Detail: "statusFallback must be initial."}
			}
			in.StatusFallback = true
		case "unfollow":
			if text != "true" {
				return in, tenancy.CSVFileError{Code: "invalid_mapping", Detail: "unfollow must be true."}
			}
			in.Unfollow = true
		}
	}
	if !file {
		return in, tenancy.CSVFileError{Code: "invalid_csv", Detail: "Attach the file as the part named file."}
	}
	return in, nil
}

func (h *handlers) csvImport(ctx context.Context, workspace, project uuid.UUID, key, progressKey *string, body *multipart.Reader) (api.CsvImportResult, int, *api.Problem, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.CsvImportResult{}, status, problem, nil
	}
	var result api.CsvImportResult
	if progressKey != nil && !tenancy.ValidProgressKey(*progressKey) {
		pb := progressKeyProblem(h.prob(ctx, 400, "bad_request", "Malformed request."))
		return result, 400, &pb, nil
	}
	in, err := readCSVForm(body)
	var file tenancy.CSVFileError
	var oversized *http.MaxBytesError
	switch {
	case errors.As(err, &oversized):
		pb := h.prob(ctx, 413, "csv_too_large", "The CSV file is larger than 5 MiB.")
		return result, 413, &pb, nil
	case err != nil && !errors.As(err, &file):
		pb := h.prob(ctx, 400, "bad_request", "Send the file as multipart/form-data.")
		return result, 400, &pb, nil
	case err == nil && key == nil:
		in.ProgressKey = progressKey
		result, err = h.tenancy.PreviewCSVImport(ctx, p.UserID, workspace, project, tenancyMeta(ctx), in)
	case err == nil:
		in.ProgressKey = progressKey
		result, err = h.tenancy.ImportCSV(ctx, p.UserID, workspace, project, tenancyMeta(ctx), *key, in)
	}
	if errors.As(err, &file) {
		code := 422
		if file.Code == "csv_too_large" {
			code = 413
		}
		pb := h.prob(ctx, code, file.Code, "The CSV file or mapping cannot be imported.")
		pb.Detail = &file.Detail
		return result, code, &pb, nil
	}
	if errors.Is(err, tenancy.ErrCSVImportBusy) {
		pb := h.prob(ctx, 409, "import_in_progress", "Another CSV import or preview is running in this workspace. Try again when it finishes.")
		return result, 409, &pb, nil
	}
	if code, pb := h.fieldProblem(ctx, err); code != 0 {
		return result, code, &pb, nil
	}
	return result, 0, nil, err
}

func (h *handlers) PreviewCsvImport(ctx context.Context, req api.PreviewCsvImportRequestObject) (api.PreviewCsvImportResponseObject, error) {
	result, code, pb, err := h.csvImport(ctx, req.Workspace, req.Project, nil, req.Params.ProgressKey, req.Body)
	if pb != nil {
		return api.PreviewCsvImportdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: *pb}, nil
	}
	if err != nil {
		return nil, err
	}
	return api.PreviewCsvImport200JSONResponse(result), nil
}

func (h *handlers) ImportCsv(ctx context.Context, req api.ImportCsvRequestObject) (api.ImportCsvResponseObject, error) {
	result, code, pb, err := h.csvImport(ctx, req.Workspace, req.Project, &req.Params.IdempotencyKey, req.Params.ProgressKey, req.Body)
	if pb != nil {
		return api.ImportCsvdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: *pb}, nil
	}
	if err != nil {
		return nil, err
	}
	return api.ImportCsv200JSONResponse(result), nil
}

func (h *handlers) GetCsvImportProgress(ctx context.Context, req api.GetCsvImportProgressRequestObject) (api.GetCsvImportProgressResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.GetCsvImportProgressdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.CSVImportProgress(ctx, p.UserID, req.Workspace, req.Key)
	if code, pb := h.fieldProblem(ctx, err); code != 0 {
		return api.GetCsvImportProgressdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: pb}, nil
	} else if err != nil {
		return nil, err
	}
	return api.GetCsvImportProgress200JSONResponse(row), nil
}

// progressKeyProblem names the Progress-Key header (ADR 0211) as the field at fault.
func progressKeyProblem(pb api.Problem) api.Problem {
	field := fieldError("Progress-Key", "invalid", "Use 1 to 128 letters, digits, dots, underscores or dashes.")
	pb.FieldErrors = &[]api.FieldError{field}
	pb.Detail = field.Message
	return pb
}

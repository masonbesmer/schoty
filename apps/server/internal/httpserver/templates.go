package httpserver

import (
	"context"
	"encoding/json"

	"schoty/internal/api"
	"schoty/internal/db/sqlcdb"
)

// templateProblem maps an error of the template operations.
func (h *handlers) templateProblem(ctx context.Context, err error) (int, api.Problem) {
	return h.fieldsProblem(ctx, err, "Check the template fields.")
}

func templateValue(row sqlcdb.IssueTemplate) (api.IssueTemplate, error) {
	v := api.IssueTemplate{Id: row.ID, ProjectId: row.ProjectID, Name: row.Name, Type: api.IssueType(row.TypeKey), Title: row.Title,
		Priority: api.Priority(row.Priority), AssigneeIds: row.AssigneeIds, LabelIds: row.LabelIds, StartOffsetDays: row.StartOffsetDays,
		DueOffsetDays: row.DueOffsetDays, Version: row.Version, CreatedAt: row.CreatedAt, UpdatedAt: row.UpdatedAt,
		Description: api.RichTextDoc{Type: "doc", SchemaVersion: 1, Content: []api.RichTextNode{}}}
	if row.Description != nil {
		if err := json.Unmarshal(row.Description, &v.Description); err != nil {
			return v, err
		}
	}
	return v, json.Unmarshal(row.CustomFields, &v.CustomFields)
}

func (h *handlers) ListIssueTemplates(ctx context.Context, req api.ListIssueTemplatesRequestObject) (api.ListIssueTemplatesResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ListIssueTemplatesdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	page, err := h.tenancy.ListIssueTemplates(ctx, p.UserID, req.Workspace, req.Project, req.Params.Cursor, pageLimit(req.Params.Limit))
	if code, problem := h.templateProblem(ctx, err); code != 0 {
		return api.ListIssueTemplatesdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	out := api.IssueTemplatePage{Items: make([]api.IssueTemplate, len(page.Items)), NextCursor: page.NextCursor}
	for i, row := range page.Items {
		if out.Items[i], err = templateValue(row); err != nil {
			return nil, err
		}
	}
	return api.ListIssueTemplates200JSONResponse(out), nil
}

func (h *handlers) GetIssueTemplate(ctx context.Context, req api.GetIssueTemplateRequestObject) (api.GetIssueTemplateResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.GetIssueTemplatedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.GetIssueTemplate(ctx, p.UserID, req.Workspace, req.Project, req.Template)
	if code, problem := h.templateProblem(ctx, err); code != 0 {
		return api.GetIssueTemplatedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	v, err := templateValue(row)
	return api.GetIssueTemplate200JSONResponse{Body: v, Headers: api.GetIssueTemplate200ResponseHeaders{ETag: versionTag(row.Version)}}, err
}

func (h *handlers) CreateIssueTemplate(ctx context.Context, req api.CreateIssueTemplateRequestObject) (api.CreateIssueTemplateResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.CreateIssueTemplatedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.CreateIssueTemplate(ctx, p.UserID, req.Workspace, req.Project, tenancyMeta(ctx), *req.Body)
	if code, problem := h.templateProblem(ctx, err); code != 0 {
		return api.CreateIssueTemplatedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	v, err := templateValue(row)
	return api.CreateIssueTemplate201JSONResponse{Body: v, Headers: api.CreateIssueTemplate201ResponseHeaders{ETag: versionTag(row.Version)}}, err
}

func (h *handlers) UpdateIssueTemplate(ctx context.Context, req api.UpdateIssueTemplateRequestObject) (api.UpdateIssueTemplateResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.UpdateIssueTemplatedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.UpdateIssueTemplate(ctx, p.UserID, req.Workspace, req.Project, req.Template, tenancyMeta(ctx), req.Params.IfMatch, *req.Body)
	if code, problem := h.templateProblem(ctx, err); code != 0 {
		return api.UpdateIssueTemplatedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	v, err := templateValue(row)
	return api.UpdateIssueTemplate200JSONResponse{Body: v, Headers: api.UpdateIssueTemplate200ResponseHeaders{ETag: versionTag(row.Version)}}, err
}

func (h *handlers) DeleteIssueTemplate(ctx context.Context, req api.DeleteIssueTemplateRequestObject) (api.DeleteIssueTemplateResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.DeleteIssueTemplatedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	err := h.tenancy.DeleteIssueTemplate(ctx, p.UserID, req.Workspace, req.Project, req.Template, tenancyMeta(ctx), req.Params.IfMatch)
	if code, problem := h.templateProblem(ctx, err); code != 0 {
		return api.DeleteIssueTemplatedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.DeleteIssueTemplate204Response{}, nil
}

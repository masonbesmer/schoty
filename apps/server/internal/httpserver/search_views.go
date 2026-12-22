package httpserver

import (
	"context"
	"errors"

	"schoty/internal/api"
	"schoty/internal/tenancy"
)

func (h *handlers) viewProblem(ctx context.Context, err error) (int, api.Problem) {
	switch {
	case errors.Is(err, tenancy.ErrInvalidSearch):
		return 422, h.prob(ctx, 422, "invalid_search", "Enter a query of 1 to 200 characters and a supported result kind.")
	case errors.Is(err, tenancy.ErrInvalidFilter):
		return 422, h.prob(ctx, 422, "invalid_issue_filter", "Use a supported filter with readable references and a valid operand.")
	case errors.Is(err, tenancy.ErrInvalidHideClosed):
		return 422, h.prob(ctx, 422, "invalid_hide_closed_after_days", "Set hideClosedAfterDays to a whole number of days from 1 to 365, or leave it out.")
	case errors.Is(err, tenancy.ErrInvalidSort):
		return 422, h.prob(ctx, 422, "invalid_issue_sort", "Choose a supported sort and direction.")
	case errors.Is(err, tenancy.ErrInvalidView):
		return 422, h.prob(ctx, 422, "invalid_saved_view", "Provide a name, a valid view scope and a supported display.")
	case errors.Is(err, tenancy.ErrDefaultBoard):
		return 409, h.prob(ctx, 409, "default_board", "A project's default board stays a board of the project, and cannot be deleted while it is the project's only board.")
	default:
		return h.fieldsProblem(ctx, err, "Check the view fields.")
	}
}

func queryIssuePage(value tenancy.QueryIssuePage) (api.IssueQueryPage, error) {
	page, err := issuePageValue(tenancy.IssuePage{Items: value.Items, NextCursor: value.NextCursor})
	return api.IssueQueryPage{Items: page.Items, Total: value.Total, NextCursor: value.NextCursor}, err
}

func (h *handlers) SearchWorkspace(ctx context.Context, req api.SearchWorkspaceRequestObject) (api.SearchWorkspaceResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.SearchWorkspacedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	kind := ""
	if req.Params.Kind != nil {
		kind = string(*req.Params.Kind)
	}
	row, err := h.tenancy.SearchWorkspace(ctx, p.UserID, req.Workspace, req.Params.Q, kind, req.Params.Cursor, pageLimit(req.Params.Limit))
	if status, problem := h.viewProblem(ctx, err); status != 0 {
		return api.SearchWorkspacedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.SearchWorkspace200JSONResponse(row), err
}

func (h *handlers) QueryIssues(ctx context.Context, req api.QueryIssuesRequestObject) (api.QueryIssuesResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.QueryIssuesdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	// An explicit hideClosedAfterDays is 1–365 (ADR 0112): 0 is refused, not read as "none" (A06-2).
	hide := tenancy.ClosedHiding{Days: deref(req.Params.HideClosedAfterDays), Released: req.Params.HideReleased != nil && *req.Params.HideReleased}
	if req.Params.HideClosedAfterDays != nil && hide.Days < 1 {
		hide.Days = -1
	}
	row, err := h.tenancy.QueryIssues(ctx, p.UserID, req.Workspace, *req.Body, req.Params.Cursor, pageLimit(req.Params.Limit),
		req.Params.ChildCounts != nil && *req.Params.ChildCounts, hide)
	if status, problem := h.viewProblem(ctx, err); status != 0 {
		return api.QueryIssuesdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	page, err := queryIssuePage(row)
	return api.QueryIssues200JSONResponse(page), err
}

func (h *handlers) ListSavedViews(ctx context.Context, req api.ListSavedViewsRequestObject) (api.ListSavedViewsResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ListSavedViewsdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.ListSavedViews(ctx, p.UserID, req.Workspace, req.Params.Cursor, pageLimit(req.Params.Limit))
	if status, problem := h.viewProblem(ctx, err); status != 0 {
		return api.ListSavedViewsdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.ListSavedViews200JSONResponse(row), err
}

func (h *handlers) CreateSavedView(ctx context.Context, req api.CreateSavedViewRequestObject) (api.CreateSavedViewResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.CreateSavedViewdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.CreateSavedView(ctx, p.UserID, req.Workspace, tenancyMeta(ctx), req.Params.IdempotencyKey, *req.Body)
	if status, problem := h.viewProblem(ctx, err); status != 0 {
		return api.CreateSavedViewdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.CreateSavedView201JSONResponse{Body: row, Headers: api.CreateSavedView201ResponseHeaders{ETag: versionTag(row.Version)}}, nil
}

func (h *handlers) GetSavedView(ctx context.Context, req api.GetSavedViewRequestObject) (api.GetSavedViewResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.GetSavedViewdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.GetSavedView(ctx, p.UserID, req.Workspace, req.View)
	if status, problem := h.viewProblem(ctx, err); status != 0 {
		return api.GetSavedViewdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.GetSavedView200JSONResponse{Body: row, Headers: api.GetSavedView200ResponseHeaders{ETag: versionTag(row.Version)}}, nil
}

func (h *handlers) UpdateSavedView(ctx context.Context, req api.UpdateSavedViewRequestObject) (api.UpdateSavedViewResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.UpdateSavedViewdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.ChangeSavedView(ctx, p.UserID, req.Workspace, req.View, tenancyMeta(ctx), req.Params.IfMatch, req.Body)
	if status, problem := h.viewProblem(ctx, err); status != 0 {
		return api.UpdateSavedViewdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.UpdateSavedView200JSONResponse{Body: row, Headers: api.UpdateSavedView200ResponseHeaders{ETag: versionTag(row.Version)}}, nil
}

func (h *handlers) DeleteSavedView(ctx context.Context, req api.DeleteSavedViewRequestObject) (api.DeleteSavedViewResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.DeleteSavedViewdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.ChangeSavedView(ctx, p.UserID, req.Workspace, req.View, tenancyMeta(ctx), req.Params.IfMatch, nil)
	if status, problem := h.viewProblem(ctx, err); status != 0 {
		return api.DeleteSavedViewdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.DeleteSavedView204Response{Headers: api.DeleteSavedView204ResponseHeaders{ETag: versionTag(row.Version)}}, nil
}

func (h *handlers) ListSavedViewResults(ctx context.Context, req api.ListSavedViewResultsRequestObject) (api.ListSavedViewResultsResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ListSavedViewResultsdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.ListSavedViewResults(ctx, p.UserID, req.Workspace, req.View, req.Params.Cursor, pageLimit(req.Params.Limit))
	if status, problem := h.viewProblem(ctx, err); status != 0 {
		return api.ListSavedViewResultsdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	page, err := queryIssuePage(row)
	return api.ListSavedViewResults200JSONResponse(page), err
}

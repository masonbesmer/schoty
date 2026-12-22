package httpserver

import (
	"context"
	"errors"

	"schoty/internal/api"
	"schoty/internal/tenancy"

	openapi "github.com/oapi-codegen/runtime/types"
)

func (h *handlers) dashboardProblem(ctx context.Context, err error) (int, api.Problem) {
	var field tenancy.IssueFieldError
	switch {
	case errors.Is(err, tenancy.ErrInvalidDashboard):
		return 422, h.prob(ctx, 422, "invalid_dashboard", "Provide a name, a valid scope and widgets that fit the grid and use saved views you can read.")
	case errors.As(err, &field):
		return h.fieldsProblem(ctx, err, dashboardFieldTitle(field))
	case errors.Is(err, tenancy.ErrVersionStale):
		return 412, h.prob(ctx, 412, "stale_version", "The dashboard changed since it was loaded. Load it again, then repeat the change.")
	case errors.Is(err, tenancy.ErrVersionMissing):
		return 428, h.prob(ctx, 428, "version_required", "Send the dashboard's current ETag in If-Match.")
	case errors.Is(err, tenancy.ErrVersionInvalid):
		return 400, h.prob(ctx, 400, "invalid_version", "If-Match must contain the dashboard's ETag.")
	}
	return h.viewProblem(ctx, err)
}

func dashboardFieldTitle(field tenancy.IssueFieldError) string {
	if field.Field == "timeZone" {
		return "Use a valid IANA time zone, such as Europe/Berlin."
	}
	return "Check the dashboard fields."
}

func (h *handlers) ListDashboards(ctx context.Context, req api.ListDashboardsRequestObject) (api.ListDashboardsResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ListDashboardsdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	page, err := h.tenancy.ListDashboards(ctx, p.UserID, req.Workspace, req.Params.Cursor, pageLimit(req.Params.Limit))
	if status, problem := h.dashboardProblem(ctx, err); status != 0 {
		return api.ListDashboardsdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.ListDashboards200JSONResponse(page), nil
}

func (h *handlers) CreateDashboard(ctx context.Context, req api.CreateDashboardRequestObject) (api.CreateDashboardResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.CreateDashboarddefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.CreateDashboard(ctx, p.UserID, req.Workspace, tenancyMeta(ctx), *req.Body)
	if status, problem := h.dashboardProblem(ctx, err); status != 0 {
		return api.CreateDashboarddefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.CreateDashboard201JSONResponse{Body: row, Headers: api.CreateDashboard201ResponseHeaders{ETag: versionTag(row.Version)}}, nil
}

func (h *handlers) GetDashboard(ctx context.Context, req api.GetDashboardRequestObject) (api.GetDashboardResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.GetDashboarddefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.GetDashboard(ctx, p.UserID, req.Workspace, req.Dashboard)
	if status, problem := h.dashboardProblem(ctx, err); status != 0 {
		return api.GetDashboarddefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.GetDashboard200JSONResponse{Body: row, Headers: api.GetDashboard200ResponseHeaders{ETag: versionTag(row.Version)}}, nil
}

func (h *handlers) UpdateDashboard(ctx context.Context, req api.UpdateDashboardRequestObject) (api.UpdateDashboardResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.UpdateDashboarddefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.ChangeDashboard(ctx, p.UserID, req.Workspace, req.Dashboard, tenancyMeta(ctx), req.Params.IfMatch, req.Body)
	if status, problem := h.dashboardProblem(ctx, err); status != 0 {
		return api.UpdateDashboarddefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.UpdateDashboard200JSONResponse{Body: row, Headers: api.UpdateDashboard200ResponseHeaders{ETag: versionTag(row.Version)}}, nil
}

func (h *handlers) DeleteDashboard(ctx context.Context, req api.DeleteDashboardRequestObject) (api.DeleteDashboardResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.DeleteDashboarddefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	_, err := h.tenancy.ChangeDashboard(ctx, p.UserID, req.Workspace, req.Dashboard, tenancyMeta(ctx), req.Params.IfMatch, nil)
	if status, problem := h.dashboardProblem(ctx, err); status != 0 {
		return api.DeleteDashboarddefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.DeleteDashboard204Response{}, nil
}

func (h *handlers) GetDashboardData(ctx context.Context, req api.GetDashboardDataRequestObject) (api.GetDashboardDataResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.GetDashboardDatadefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	d, err := h.tenancy.DashboardData(ctx, p.UserID, req.Workspace, req.Dashboard, req.Params.TimeZone)
	if status, problem := h.dashboardProblem(ctx, err); status != 0 {
		return api.GetDashboardDatadefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	out := api.DashboardData{DashboardId: d.ID, Version: d.Version, Today: openapi.Date{Time: d.Today}, Widgets: make([]api.DashboardWidgetData, len(d.Widgets))}
	for i, w := range d.Widgets {
		value := api.DashboardWidgetData{Kind: w.Kind, Status: api.DashboardWidgetDataStatusOk, Count: w.Count}
		switch {
		case w.Forbidden:
			value.Status = api.DashboardWidgetDataStatusForbidden
		case w.Error != "":
			value.Status, value.Reason = api.DashboardWidgetDataStatusError, &w.Error
		case w.List != nil:
			items, err := issueValues(w.List.Items)
			if err != nil {
				return nil, err
			}
			value.List = &api.DashboardListData{Items: items, Total: w.List.Total, Truncated: w.List.NextCursor != nil, FilterRedacted: w.List.FilterRedacted}
		case w.Calendar != nil:
			calendar := scheduleValue(*w.Calendar)
			value.Calendar = &calendar
		case w.MyWork != nil:
			work, err := personalDashboardValue(*w.MyWork)
			if err != nil {
				return nil, err
			}
			value.MyWork = &work
		}
		out.Widgets[i] = value
	}
	return api.GetDashboardData200JSONResponse(out), nil
}

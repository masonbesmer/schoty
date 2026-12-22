package httpserver

import (
	"context"

	"schoty/internal/api"
	"schoty/internal/tenancy"

	openapi "github.com/oapi-codegen/runtime/types"
)

func issueValues(rows []tenancy.Issue) ([]api.Issue, error) {
	out := make([]api.Issue, len(rows))
	for i, row := range rows {
		var err error
		if out[i], err = issueValue(row); err != nil {
			return nil, err
		}
	}
	return out, nil
}

func (h *handlers) GetPersonalDashboard(ctx context.Context, req api.GetPersonalDashboardRequestObject) (api.GetPersonalDashboardResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.GetPersonalDashboarddefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	d, err := h.tenancy.PersonalDashboard(ctx, p.UserID, req.Workspace, req.Params.TimeZone)
	if code, problem := h.dashboardProblem(ctx, err); code != 0 {
		return api.GetPersonalDashboarddefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	out, err := personalDashboardValue(d)
	if err != nil {
		return nil, err
	}
	return api.GetPersonalDashboard200JSONResponse(out), nil
}

func personalDashboardValue(d tenancy.Dashboard) (api.PersonalDashboard, error) {
	var err error
	out := api.PersonalDashboard{Today: openapi.Date{Time: d.Today}, UnreadNotifications: d.Unread}
	for _, part := range []struct {
		dst *[]api.Issue
		src []tenancy.Issue
	}{{&out.Overdue, d.Overdue}, {&out.DueToday, d.DueToday}, {&out.Upcoming, d.Upcoming}, {&out.Later, d.Rest}, {&out.CreatedByMe, d.CreatedByMe}} {
		if *part.dst, err = issueValues(part.src); err != nil {
			return out, err
		}
	}
	return out, nil
}

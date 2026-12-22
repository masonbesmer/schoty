package httpserver

import (
	"context"
	"fmt"

	"schoty/internal/api"
	"schoty/internal/tenancy"

	openapi "github.com/oapi-codegen/runtime/types"
)

// recurrenceProblem maps an error of the recurring issue operations.
func (h *handlers) recurrenceProblem(ctx context.Context, err error) (int, api.Problem) {
	return h.fieldsProblem(ctx, err, "Check the recurring issue fields.")
}

func recurrenceValue(row tenancy.Recurrence) api.Recurrence {
	minutes := row.LocalTime.Microseconds / 60_000_000
	v := api.Recurrence{Id: row.ID, ProjectId: row.ProjectID, TemplateId: row.TemplateID, Frequency: api.RecurrenceFrequency(row.Frequency),
		Interval: row.IntervalCount, ByDay: []api.Weekday{}, ByMonthDay: []int32{}, StartDate: openapi.Date{Time: row.StartDate.Time},
		Time: fmt.Sprintf("%02d:%02d", minutes/60, minutes%60), TimeZone: row.TimeZone, State: api.RecurrenceState(row.State),
		PauseReason: (*api.RecurrencePauseReason)(row.PauseReason), OwnerId: row.OwnerID, Version: row.Version,
		CreatedAt: row.CreatedAt, UpdatedAt: row.UpdatedAt}
	for _, d := range row.ByDay {
		v.ByDay = append(v.ByDay, tenancy.WeekdayName(d))
	}
	for _, d := range row.ByMonthDay {
		v.ByMonthDay = append(v.ByMonthDay, int32(d))
	}
	if row.State == "active" && row.NextAt != nil {
		next := row.NextAt.UTC()
		v.NextOccurrenceAt = &next
	}
	if row.LastDate.Valid {
		v.LastOccurrenceDate = &openapi.Date{Time: row.LastDate.Time}
	}
	skipped := int32(row.Skipped)
	v.SkippedCount = &skipped
	return v
}

func (h *handlers) ListRecurrences(ctx context.Context, req api.ListRecurrencesRequestObject) (api.ListRecurrencesResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ListRecurrencesdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	page, err := h.tenancy.ListRecurrences(ctx, p.UserID, req.Workspace, req.Project, req.Params.Cursor, pageLimit(req.Params.Limit))
	if code, problem := h.recurrenceProblem(ctx, err); code != 0 {
		return api.ListRecurrencesdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	out := api.RecurrencePage{Items: make([]api.Recurrence, len(page.Items)), NextCursor: page.NextCursor}
	for i, row := range page.Items {
		out.Items[i] = recurrenceValue(row)
	}
	return api.ListRecurrences200JSONResponse(out), nil
}

func (h *handlers) GetRecurrence(ctx context.Context, req api.GetRecurrenceRequestObject) (api.GetRecurrenceResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.GetRecurrencedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.GetRecurrence(ctx, p.UserID, req.Workspace, req.Project, req.Recurrence)
	if code, problem := h.recurrenceProblem(ctx, err); code != 0 {
		return api.GetRecurrencedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.GetRecurrence200JSONResponse{Body: recurrenceValue(row), Headers: api.GetRecurrence200ResponseHeaders{ETag: versionTag(row.Version)}}, nil
}

func (h *handlers) CreateRecurrence(ctx context.Context, req api.CreateRecurrenceRequestObject) (api.CreateRecurrenceResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.CreateRecurrencedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.CreateRecurrence(ctx, p.UserID, req.Workspace, req.Project, tenancyMeta(ctx), *req.Body)
	if code, problem := h.recurrenceProblem(ctx, err); code != 0 {
		return api.CreateRecurrencedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.CreateRecurrence201JSONResponse{Body: recurrenceValue(row), Headers: api.CreateRecurrence201ResponseHeaders{ETag: versionTag(row.Version)}}, nil
}

func (h *handlers) UpdateRecurrence(ctx context.Context, req api.UpdateRecurrenceRequestObject) (api.UpdateRecurrenceResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.UpdateRecurrencedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.UpdateRecurrence(ctx, p.UserID, req.Workspace, req.Project, req.Recurrence, tenancyMeta(ctx), req.Params.IfMatch, *req.Body)
	if code, problem := h.recurrenceProblem(ctx, err); code != 0 {
		return api.UpdateRecurrencedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.UpdateRecurrence200JSONResponse{Body: recurrenceValue(row), Headers: api.UpdateRecurrence200ResponseHeaders{ETag: versionTag(row.Version)}}, nil
}

func (h *handlers) DeleteRecurrence(ctx context.Context, req api.DeleteRecurrenceRequestObject) (api.DeleteRecurrenceResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.DeleteRecurrencedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	err := h.tenancy.DeleteRecurrence(ctx, p.UserID, req.Workspace, req.Project, req.Recurrence, tenancyMeta(ctx), req.Params.IfMatch)
	if code, problem := h.recurrenceProblem(ctx, err); code != 0 {
		return api.DeleteRecurrencedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.DeleteRecurrence204Response{}, nil
}

func (h *handlers) SetRecurrenceState(ctx context.Context, req api.SetRecurrenceStateRequestObject) (api.SetRecurrenceStateResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.SetRecurrenceStatedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.SetRecurrenceState(ctx, p.UserID, req.Workspace, req.Project, req.Recurrence, tenancyMeta(ctx), req.Params.IfMatch, req.Body.State)
	if code, problem := h.recurrenceProblem(ctx, err); code != 0 {
		return api.SetRecurrenceStatedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.SetRecurrenceState200JSONResponse{Body: recurrenceValue(row), Headers: api.SetRecurrenceState200ResponseHeaders{ETag: versionTag(row.Version)}}, nil
}

func (h *handlers) CatchUpRecurrence(ctx context.Context, req api.CatchUpRecurrenceRequestObject) (api.CatchUpRecurrenceResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.CatchUpRecurrencedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.CatchUpRecurrence(ctx, p.UserID, req.Workspace, req.Project, req.Recurrence, tenancyMeta(ctx), req.Params.IfMatch, req.Body.Limit)
	if code, problem := h.recurrenceProblem(ctx, err); code != 0 {
		return api.CatchUpRecurrencedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.CatchUpRecurrence200JSONResponse{Body: recurrenceValue(row), Headers: api.CatchUpRecurrence200ResponseHeaders{ETag: versionTag(row.Version)}}, nil
}

func (h *handlers) ListRecurrenceOccurrences(ctx context.Context, req api.ListRecurrenceOccurrencesRequestObject) (api.ListRecurrenceOccurrencesResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ListRecurrenceOccurrencesdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	page, err := h.tenancy.ListRecurrenceOccurrences(ctx, p.UserID, req.Workspace, req.Project, req.Recurrence, req.Params.Cursor, pageLimit(req.Params.Limit))
	if code, problem := h.recurrenceProblem(ctx, err); code != 0 {
		return api.ListRecurrenceOccurrencesdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	out := api.RecurrenceOccurrencePage{Items: make([]api.RecurrenceOccurrence, len(page.Items)), NextCursor: page.NextCursor}
	for i, o := range page.Items {
		out.Items[i] = api.RecurrenceOccurrence{Date: openapi.Date{Time: o.OccurrenceDate.Time}, OccursAt: o.OccursAt.UTC(),
			State: api.RecurrenceOccurrenceState(o.State), IssueId: o.IssueID}
	}
	return api.ListRecurrenceOccurrences200JSONResponse(out), nil
}

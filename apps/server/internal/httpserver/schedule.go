package httpserver

import (
	"context"
	"encoding/json"
	"errors"

	"schoty/internal/api"
	"schoty/internal/tenancy"

	"github.com/jackc/pgx/v5/pgtype"
	openapi "github.com/oapi-codegen/runtime/types"
)

func (h *handlers) scheduleProblem(ctx context.Context, err error) (int, api.Problem) {
	switch {
	case errors.Is(err, tenancy.ErrReschedulePlan):
		return 409, h.prob(ctx, 409, "reschedule_plan_invalid", "The plan is unknown, already used, expired or for another issue. Preview the change again.")
	case errors.Is(err, tenancy.ErrReschedulePlanStale):
		return 409, h.prob(ctx, 409, "reschedule_plan_stale", "Issues changed since the preview. Preview the change again.")
	case errors.Is(err, tenancy.ErrRescheduleTooLarge):
		return 422, h.prob(ctx, 422, "reschedule_too_large", "More than 500 issues follow this one.")
	case errors.As(err, new(tenancy.IssueFieldError)):
		return h.fieldsProblem(ctx, err, "Check the dates and the filter.")
	default:
		return h.viewProblem(ctx, err)
	}
}

func optionalDate(d pgtype.Date) *openapi.Date {
	if !d.Valid {
		return nil
	}
	return &openapi.Date{Time: d.Time}
}

func (h *handlers) GetSchedule(ctx context.Context, req api.GetScheduleRequestObject) (api.GetScheduleResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.GetScheduledefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	in := tenancy.ScheduleQuery{From: req.Params.From.Time, To: req.Params.To.Time, ViewID: req.Params.ViewId}
	var err error
	if req.Params.Filter != nil {
		in.Filter = &api.IssueFilter{}
		if len(*req.Params.Filter) > 8192 || json.Unmarshal([]byte(*req.Params.Filter), in.Filter) != nil {
			err = tenancy.ErrInvalidFilter
		}
	}
	var s tenancy.Schedule
	if err == nil {
		s, err = h.tenancy.Schedule(ctx, p.UserID, req.Workspace, in)
	}
	if code, problem := h.scheduleProblem(ctx, err); code != 0 {
		return api.GetScheduledefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.GetSchedule200JSONResponse(scheduleValue(s)), nil
}

func scheduleValue(s tenancy.Schedule) api.Schedule {
	out := api.Schedule{From: openapi.Date{Time: s.From}, To: openapi.Date{Time: s.To}, Truncated: s.Truncated,
		MilestonesTruncated: s.MilestonesTruncated, FilterRedacted: s.FilterRedacted, Issues: make([]api.ScheduleIssue, len(s.Issues)),
		Milestones: make([]api.Milestone, len(s.Milestones)), Dependencies: make([]api.ScheduleDependency, len(s.Dependencies))}
	for i, r := range s.Issues {
		out.Issues[i] = api.ScheduleIssue{Id: r.ID, ProjectId: r.ProjectID, Key: r.Key, Title: r.Title, StartDate: optionalDate(r.StartDate),
			DueDate: optionalDate(r.DueDate), StatusCategory: api.StatusCategory(r.Category), AssigneeIds: r.AssigneeIDs, Version: r.Version}
	}
	for i, m := range s.Milestones {
		out.Milestones[i] = milestoneValue(m)
	}
	for i, d := range s.Dependencies {
		out.Dependencies[i] = api.ScheduleDependency{FromIssueId: d[0], ToIssueId: d[1]}
	}
	return out
}

func (h *handlers) PreviewReschedule(ctx context.Context, req api.PreviewRescheduleRequestObject) (api.PreviewRescheduleResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.PreviewRescheduledefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	plan, err := h.tenancy.PreviewReschedule(ctx, p.UserID, req.Workspace, req.Issue, dateValue(req.Body.StartDate), dateValue(req.Body.DueDate))
	if code, problem := h.scheduleProblem(ctx, err); code != 0 {
		return api.PreviewRescheduledefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	out := api.ReschedulePreview{Token: plan.Token, ExpiresAt: plan.ExpiresAt,
		Changes: make([]api.RescheduleChange, len(plan.Changes)), Conflicts: make([]api.RescheduleConflict, len(plan.Conflicts))}
	for i, c := range plan.Changes {
		out.Changes[i] = api.RescheduleChange{Issue: c.Issue, Version: c.Version, OldStartDate: optionalDate(c.OldStart),
			OldDueDate: optionalDate(c.OldDue), StartDate: optionalDate(c.Start), DueDate: optionalDate(c.Due)}
	}
	for i, c := range plan.Conflicts {
		out.Conflicts[i] = api.RescheduleConflict{Issue: c.Issue, Reason: api.RescheduleConflictReason(c.Reason)}
	}
	return api.PreviewReschedule200JSONResponse(out), nil
}

func (h *handlers) ApplyReschedule(ctx context.Context, req api.ApplyRescheduleRequestObject) (api.ApplyRescheduleResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ApplyRescheduledefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	rows, err := h.tenancy.ApplyReschedule(ctx, p.UserID, req.Workspace, req.Issue, tenancyMeta(ctx), req.Body.Token)
	if code, problem := h.scheduleProblem(ctx, err); code != 0 {
		return api.ApplyRescheduledefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	items, err := issueValues(rows)
	if err != nil {
		return nil, err
	}
	return api.ApplyReschedule200JSONResponse{Items: items}, nil
}

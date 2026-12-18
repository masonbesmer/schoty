package httpserver

import (
	"context"

	"schoty/internal/api"
	"schoty/internal/tenancy"

	"github.com/google/uuid"
)

func idList(ids *api.IssueReferenceIDs) []uuid.UUID {
	if ids == nil {
		return nil
	}
	return *ids
}

func (h *handlers) BulkEditIssues(ctx context.Context, req api.BulkEditIssuesRequestObject) (api.BulkEditIssuesResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.BulkEditIssuesdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	body := req.Body
	c := body.Changes
	in := tenancy.BulkEdit{Atomic: body.Atomic != nil && *body.Atomic, Changes: tenancy.BulkChanges{
		Priority: (*string)(c.Priority), StartDate: dateUpdate(c.StartDate), DueDate: dateUpdate(c.DueDate), Status: c.Status, Milestone: milestoneUpdate(c.MilestoneId),
		AddLabels: idList(c.AddLabelIds), RemoveLabels: idList(c.RemoveLabelIds),
		AddAssignees: idList(c.AddAssigneeIds), RemoveAssignees: idList(c.RemoveAssigneeIds),
		Trash: c.Trash != nil && bool(*c.Trash), CustomFields: c.CustomFields,
	}}
	if c.AcknowledgedWarnings != nil {
		warnings := make([]string, len(*c.AcknowledgedWarnings))
		for i, w := range *c.AcknowledgedWarnings {
			warnings[i] = string(w)
		}
		in.Changes.AcknowledgedWarnings = &warnings
	}
	for _, item := range body.Items {
		in.Items = append(in.Items, tenancy.BulkItem{ID: item.Id, Version: item.Version})
	}
	describe := func(err error) api.Problem {
		code, problem := h.workflowProblem(ctx, err)
		if code == 0 {
			h.Log.Log(ctx, failureLevel(ctx, err), "bulk edit item failed", "error", err)
			return h.prob(ctx, 500, "internal_error", "The server could not update this issue.")
		}
		return problem
	}
	result, err := h.tenancy.BulkEditIssues(ctx, p.UserID, req.Workspace, tenancyMeta(ctx), req.Params.IdempotencyKey, in, describe)
	if code, problem := h.fieldProblem(ctx, err); code != 0 {
		return api.BulkEditIssuesdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	out := api.IssueBulkResult{Committed: result.Committed, Results: make([]api.IssueBulkItemResult, len(result.Items))}
	for i, item := range result.Items {
		out.Results[i] = api.IssueBulkItemResult{Id: item.ID, Outcome: api.IssueBulkItemResultOutcome(item.Outcome), Problem: item.Problem}
		if item.Issue != nil {
			value, err := issueValue(*item.Issue)
			if err != nil {
				return nil, err
			}
			out.Results[i].Issue = &value
		}
	}
	return api.BulkEditIssues200JSONResponse(out), nil
}

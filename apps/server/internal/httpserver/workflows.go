package httpserver

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"schoty/internal/api"
	"schoty/internal/tenancy"
	"schoty/internal/workflow"
)

func (h *handlers) workflowProblem(ctx context.Context, err error) (int, api.Problem) {
	var choice tenancy.TransitionChoiceError
	var stranded tenancy.BindingStatusError
	var field tenancy.IssueFieldError
	switch {
	case errors.As(err, &stranded):
		result := h.prob(ctx, 409, "binding_status_unreachable",
			"This workflow's rules would not let you put some of the type's issues in the status they are in.")
		keys := stranded.Issues
		if len(keys) > 10 {
			keys = append(keys[:10:10], fmt.Sprintf("%d more", len(stranded.Issues)-10))
		}
		detail := fmt.Sprintf("This workflow's rules would not let you put %s in the status they are in. Change their status first, "+
			"or ask a workspace owner or admin to choose this workflow.", strings.Join(keys, ", "))
		result.Detail = &detail
		return 409, failedRules(tenancy.TransitionRuleError{Rules: stranded.Rules}, result)
	case errors.As(err, &choice):
		result := h.prob(ctx, 409, "transition_choice_required", "Choose one of the available transitions.")
		result.Transitions = &choice.Transitions
		return 409, result
	case errors.Is(err, workflow.ErrDefinition):
		return 422, h.prob(ctx, 422, "invalid_workflow", "Check the workflow statuses, transitions and rules.")
	case errors.Is(err, tenancy.ErrWorkflowDraft):
		return 409, h.prob(ctx, 409, "workflow_draft_conflict", "The operation requires a different draft state.")
	case errors.Is(err, tenancy.ErrWorkflowPreview):
		return 409, h.prob(ctx, 409, "stale_workflow_preview", "Generate a current publication preview.")
	case errors.Is(err, tenancy.ErrWorkflowMapping):
		return 422, h.prob(ctx, 422, "invalid_workflow_mapping", "Supply an explicit mapping for each removed status still in use.")
	case errors.Is(err, tenancy.ErrTransitionUnavailable):
		return 422, failedRules(err, h.prob(ctx, 422, "transition_unavailable", "The transition is unavailable for this issue."))
	case errors.Is(err, tenancy.ErrTransitionValidator):
		return 422, failedRules(err, h.prob(ctx, 422, "transition_validation_failed", "The issue did not satisfy a workflow validator."))
	case errors.Is(err, tenancy.ErrTransitionWarning):
		result := h.prob(ctx, 409, "transition_warning", "Review and acknowledge the workflow warning.")
		result.Warnings = &[]string{"blocked"}
		return 409, result
	case errors.As(err, &field) && (field.Field == "name" || field.Field == "definition.statuses"):
		return h.fieldsProblem(ctx, err, "Check the workflow's names.")
	default:
		return h.fieldProblem(ctx, err)
	}
}

func (h *handlers) ListWorkflows(ctx context.Context, req api.ListWorkflowsRequestObject) (api.ListWorkflowsResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ListWorkflowsdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	result, err := h.tenancy.ListWorkflows(ctx, p.UserID, req.Workspace, req.Params.Cursor, pageLimit(req.Params.Limit))
	if status, problem := h.workflowProblem(ctx, err); status != 0 {
		return api.ListWorkflowsdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.ListWorkflows200JSONResponse(result), nil
}

func (h *handlers) CreateWorkflow(ctx context.Context, req api.CreateWorkflowRequestObject) (api.CreateWorkflowResponseObject, error) {
	p, problem, status := h.recentlySignedIn(ctx)
	if problem != nil {
		return api.CreateWorkflowdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	result, err := h.tenancy.CreateWorkflow(ctx, p.UserID, req.Workspace, tenancyMeta(ctx), req.Params.IdempotencyKey, *req.Body)
	if status, problem := h.workflowProblem(ctx, err); status != 0 {
		return api.CreateWorkflowdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.CreateWorkflow201JSONResponse{Body: result, Headers: api.CreateWorkflow201ResponseHeaders{ETag: versionTag(result.Revision)}}, err
}

func (h *handlers) GetWorkflow(ctx context.Context, req api.GetWorkflowRequestObject) (api.GetWorkflowResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.GetWorkflowdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	result, err := h.tenancy.GetWorkflow(ctx, p.UserID, req.Workspace, req.Workflow)
	if status, problem := h.workflowProblem(ctx, err); status != 0 {
		return api.GetWorkflowdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.GetWorkflow200JSONResponse{Body: result, Headers: api.GetWorkflow200ResponseHeaders{ETag: versionTag(result.Revision)}}, err
}

func (h *handlers) CloneWorkflowDraft(ctx context.Context, req api.CloneWorkflowDraftRequestObject) (api.CloneWorkflowDraftResponseObject, error) {
	p, problem, status := h.recentlySignedIn(ctx)
	if problem != nil {
		return api.CloneWorkflowDraftdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	result, err := h.tenancy.CloneWorkflowDraft(ctx, p.UserID, req.Workspace, req.Workflow, tenancyMeta(ctx), req.Params.IfMatch, req.Params.IdempotencyKey, *req.Body)
	if status, problem := h.workflowProblem(ctx, err); status != 0 {
		return api.CloneWorkflowDraftdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.CloneWorkflowDraft200JSONResponse{Body: result, Headers: api.CloneWorkflowDraft200ResponseHeaders{ETag: versionTag(result.Revision)}}, err
}

func (h *handlers) UpdateWorkflowDraft(ctx context.Context, req api.UpdateWorkflowDraftRequestObject) (api.UpdateWorkflowDraftResponseObject, error) {
	p, problem, status := h.recentlySignedIn(ctx)
	if problem != nil {
		return api.UpdateWorkflowDraftdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	result, err := h.tenancy.UpdateWorkflowDraft(ctx, p.UserID, req.Workspace, req.Workflow, tenancyMeta(ctx), req.Params.IfMatch, *req.Body)
	if status, problem := h.workflowProblem(ctx, err); status != 0 {
		return api.UpdateWorkflowDraftdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.UpdateWorkflowDraft200JSONResponse{Body: result, Headers: api.UpdateWorkflowDraft200ResponseHeaders{ETag: versionTag(result.Revision)}}, err
}

func (h *handlers) DiscardWorkflowDraft(ctx context.Context, req api.DiscardWorkflowDraftRequestObject) (api.DiscardWorkflowDraftResponseObject, error) {
	p, problem, status := h.recentlySignedIn(ctx)
	if problem != nil {
		return api.DiscardWorkflowDraftdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	result, err := h.tenancy.DiscardWorkflowDraft(ctx, p.UserID, req.Workspace, req.Workflow, tenancyMeta(ctx), req.Params.IfMatch)
	if status, problem := h.workflowProblem(ctx, err); status != 0 {
		return api.DiscardWorkflowDraftdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.DiscardWorkflowDraft200JSONResponse{Body: result, Headers: api.DiscardWorkflowDraft200ResponseHeaders{ETag: versionTag(result.Revision)}}, err
}

func (h *handlers) UpdateWorkflowSettings(ctx context.Context, req api.UpdateWorkflowSettingsRequestObject) (api.UpdateWorkflowSettingsResponseObject, error) {
	p, problem, status := h.recentlySignedIn(ctx)
	if problem != nil {
		return api.UpdateWorkflowSettingsdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	result, err := h.tenancy.UpdateWorkflowSettings(ctx, p.UserID, req.Workspace, req.Workflow, tenancyMeta(ctx), req.Params.IfMatch, *req.Body)
	if status, problem := h.workflowProblem(ctx, err); status != 0 {
		return api.UpdateWorkflowSettingsdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.UpdateWorkflowSettings200JSONResponse{Body: result, Headers: api.UpdateWorkflowSettings200ResponseHeaders{ETag: versionTag(result.Revision)}}, err
}

func (h *handlers) PreviewWorkflowPublication(ctx context.Context, req api.PreviewWorkflowPublicationRequestObject) (api.PreviewWorkflowPublicationResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.PreviewWorkflowPublicationdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	result, err := h.tenancy.PreviewWorkflowPublication(ctx, p.UserID, req.Workspace, req.Workflow, req.Params.IfMatch, *req.Body)
	if status, problem := h.workflowProblem(ctx, err); status != 0 {
		return api.PreviewWorkflowPublicationdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.PreviewWorkflowPublication200JSONResponse(result), nil
}

func (h *handlers) PublishWorkflow(ctx context.Context, req api.PublishWorkflowRequestObject) (api.PublishWorkflowResponseObject, error) {
	p, problem, status := h.recentlySignedIn(ctx)
	if problem != nil {
		return api.PublishWorkflowdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	result, err := h.tenancy.PublishWorkflow(ctx, p.UserID, req.Workspace, req.Workflow, tenancyMeta(ctx), req.Params.IfMatch, req.Params.IdempotencyKey, *req.Body)
	if status, problem := h.workflowProblem(ctx, err); status != 0 {
		return api.PublishWorkflowdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.PublishWorkflow200JSONResponse{Body: result, Headers: api.PublishWorkflow200ResponseHeaders{ETag: versionTag(result.Revision)}}, err
}

func (h *handlers) ListWorkflowVersions(ctx context.Context, req api.ListWorkflowVersionsRequestObject) (api.ListWorkflowVersionsResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ListWorkflowVersionsdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	var after int64
	if req.Params.AfterVersion != nil {
		after = *req.Params.AfterVersion
	}
	result, err := h.tenancy.ListWorkflowVersions(ctx, p.UserID, req.Workspace, req.Workflow, after, pageLimit(req.Params.Limit))
	if status, problem := h.workflowProblem(ctx, err); status != 0 {
		return api.ListWorkflowVersionsdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.ListWorkflowVersions200JSONResponse(result), nil
}

func (h *handlers) BindProjectWorkflow(ctx context.Context, req api.BindProjectWorkflowRequestObject) (api.BindProjectWorkflowResponseObject, error) {
	p, problem, status := h.recentlySignedIn(ctx)
	if problem != nil {
		return api.BindProjectWorkflowdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	result, version, err := h.tenancy.BindProjectWorkflow(ctx, p.UserID, req.Workspace, req.Project, tenancyMeta(ctx), req.TypeId, req.Params.IfMatch, *req.Body)
	if status, problem := h.workflowProblem(ctx, err); status != 0 {
		return api.BindProjectWorkflowdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.BindProjectWorkflow200JSONResponse{Body: result, Headers: api.BindProjectWorkflow200ResponseHeaders{ETag: versionTag(version)}}, err
}

func (h *handlers) ListIssueTransitions(ctx context.Context, req api.ListIssueTransitionsRequestObject) (api.ListIssueTransitionsResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ListIssueTransitionsdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	result, version, err := h.tenancy.ListIssueTransitions(ctx, p.UserID, req.Workspace, req.Issue, req.Params.To)
	if status, problem := h.workflowProblem(ctx, err); status != 0 {
		return api.ListIssueTransitionsdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.ListIssueTransitions200JSONResponse{Body: result, Headers: api.ListIssueTransitions200ResponseHeaders{ETag: versionTag(version)}}, err
}

func (h *handlers) TransitionIssue(ctx context.Context, req api.TransitionIssueRequestObject) (api.TransitionIssueResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.TransitionIssuedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.TransitionIssue(ctx, p.UserID, req.Workspace, req.Issue, tenancyMeta(ctx), req.Params.IfMatch, req.Params.IdempotencyKey, *req.Body)
	if status, problem := h.workflowProblem(ctx, err); status != 0 {
		return api.TransitionIssuedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	result, err := issueValue(row)
	return api.TransitionIssue200JSONResponse{Body: result, Headers: api.TransitionIssue200ResponseHeaders{ETag: versionTag(row.Version)}}, err
}

func (h *handlers) GetIssueStatusHistory(ctx context.Context, req api.GetIssueStatusHistoryRequestObject) (api.GetIssueStatusHistoryResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.GetIssueStatusHistorydefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	result, err := h.tenancy.GetIssueStatusHistory(ctx, p.UserID, req.Workspace, req.Issue)
	if status, problem := h.workflowProblem(ctx, err); status != 0 {
		return api.GetIssueStatusHistorydefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.GetIssueStatusHistory200JSONResponse(result), nil
}

// failedRules names the rules that blocked a transition and what they ask for, never the facts they read.
func failedRules(err error, p api.Problem) api.Problem {
	var rules tenancy.TransitionRuleError
	if errors.As(err, &rules) && len(rules.Rules) > 0 {
		kinds := make([]string, len(rules.Rules))
		for i, kind := range rules.Rules {
			kinds[i] = string(kind)
		}
		p.FailedRules = &kinds
		if len(rules.Unmet) > 0 {
			p.UnmetRules = &rules.Unmet
		}
	}
	return p
}

func (h *handlers) ListIssueApprovals(ctx context.Context, req api.ListIssueApprovalsRequestObject) (api.ListIssueApprovalsResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ListIssueApprovalsdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	result, err := h.tenancy.ListIssueApprovals(ctx, p.UserID, req.Workspace, req.Issue)
	if status, problem := h.workflowProblem(ctx, err); status != 0 {
		return api.ListIssueApprovalsdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.ListIssueApprovals200JSONResponse(result), nil
}

// ListIssuesAwaitingApproval lists the issues waiting for the caller's approval (ADR 0113).
func (h *handlers) ListIssuesAwaitingApproval(ctx context.Context, req api.ListIssuesAwaitingApprovalRequestObject) (api.ListIssuesAwaitingApprovalResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ListIssuesAwaitingApprovaldefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	page, err := h.tenancy.ListIssuesAwaitingApproval(ctx, p.UserID, req.Workspace, req.Params.Cursor, pageLimit(req.Params.Limit))
	if status, problem := h.workflowProblem(ctx, err); status != 0 {
		return api.ListIssuesAwaitingApprovaldefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	value, err := issuePageValue(page)
	return api.ListIssuesAwaitingApproval200JSONResponse(value), err
}

func (h *handlers) ApproveIssue(ctx context.Context, req api.ApproveIssueRequestObject) (api.ApproveIssueResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ApproveIssuedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	result, version, err := h.tenancy.SetIssueApproval(ctx, p.UserID, req.Workspace, req.Issue, tenancyMeta(ctx), req.Params.IfMatch, true)
	if status, problem := h.workflowProblem(ctx, err); status != 0 {
		return api.ApproveIssuedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.ApproveIssue200JSONResponse{Body: result, Headers: api.ApproveIssue200ResponseHeaders{ETag: versionTag(version)}}, nil
}

func (h *handlers) WithdrawIssueApproval(ctx context.Context, req api.WithdrawIssueApprovalRequestObject) (api.WithdrawIssueApprovalResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.WithdrawIssueApprovaldefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	result, version, err := h.tenancy.SetIssueApproval(ctx, p.UserID, req.Workspace, req.Issue, tenancyMeta(ctx), req.Params.IfMatch, false)
	if status, problem := h.workflowProblem(ctx, err); status != 0 {
		return api.WithdrawIssueApprovaldefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.WithdrawIssueApproval200JSONResponse{Body: result, Headers: api.WithdrawIssueApproval200ResponseHeaders{ETag: versionTag(version)}}, nil
}

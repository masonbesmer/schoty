package httpserver

import (
	"context"

	"schoty/internal/api"
)

func (h *handlers) ListIssueChildren(ctx context.Context, req api.ListIssueChildrenRequestObject) (api.ListIssueChildrenResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ListIssueChildrendefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	page, err := h.tenancy.ListIssueChildren(ctx, p.UserID, req.Workspace, req.Issue, req.Params.Cursor, pageLimit(req.Params.Limit))
	if status, problem := h.issueProblem(ctx, err); status != 0 {
		return api.ListIssueChildrendefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	value, err := issuePageValue(page)
	return api.ListIssueChildren200JSONResponse(value), err
}

func (h *handlers) ListIssueRelations(ctx context.Context, req api.ListIssueRelationsRequestObject) (api.ListIssueRelationsResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ListIssueRelationsdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	page, err := h.tenancy.ListIssueRelations(ctx, p.UserID, req.Workspace, req.Issue, req.Params.Cursor, pageLimit(req.Params.Limit))
	if status, problem := h.issueProblem(ctx, err); status != 0 {
		return api.ListIssueRelationsdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.ListIssueRelations200JSONResponse(page), nil
}

func (h *handlers) ListIssueReferencedBy(ctx context.Context, req api.ListIssueReferencedByRequestObject) (api.ListIssueReferencedByResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ListIssueReferencedBydefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	page, err := h.tenancy.ListIssueReferencedBy(ctx, p.UserID, req.Workspace, req.Issue, req.Params.Cursor, pageLimit(req.Params.Limit))
	if status, problem := h.issueProblem(ctx, err); status != 0 {
		return api.ListIssueReferencedBydefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.ListIssueReferencedBy200JSONResponse(page), nil
}

func (h *handlers) CreateIssueRelation(ctx context.Context, req api.CreateIssueRelationRequestObject) (api.CreateIssueRelationResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.CreateIssueRelationdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	edge, version, err := h.tenancy.CreateIssueRelation(ctx, p.UserID, req.Workspace, req.Issue, tenancyMeta(ctx), req.Params.IfMatch, req.Params.IdempotencyKey, *req.Body)
	if status, problem := h.issueProblem(ctx, err); status != 0 {
		return api.CreateIssueRelationdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.CreateIssueRelation201JSONResponse{Body: edge, Headers: api.CreateIssueRelation201ResponseHeaders{ETag: versionTag(version)}}, nil
}

func (h *handlers) DeleteIssueRelation(ctx context.Context, req api.DeleteIssueRelationRequestObject) (api.DeleteIssueRelationResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.DeleteIssueRelationdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	version, err := h.tenancy.DeleteIssueRelation(ctx, p.UserID, req.Workspace, req.Issue, req.Relation, tenancyMeta(ctx), req.Params.IfMatch, req.Params.IdempotencyKey)
	if status, problem := h.issueProblem(ctx, err); status != 0 {
		return api.DeleteIssueRelationdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.DeleteIssueRelation204Response{Headers: api.DeleteIssueRelation204ResponseHeaders{ETag: versionTag(version)}}, nil
}

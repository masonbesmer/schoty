package httpserver

import (
	"context"

	"schoty/internal/api"
	"schoty/internal/tenancy"
)

func auditLimit(limit *int32) int32 {
	if limit == nil {
		return 50
	}
	return *limit
}

func (h *handlers) ListWorkspaceAuditEvents(ctx context.Context, req api.ListWorkspaceAuditEventsRequestObject) (api.ListWorkspaceAuditEventsResponseObject, error) {
	p, pr, code := h.signedIn(ctx)
	if pr != nil {
		return api.ListWorkspaceAuditEventsdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: *pr}, nil
	}
	q := req.Params
	page, err := h.tenancy.ListWorkspaceAuditEvents(ctx, p.UserID, req.Workspace,
		tenancy.AuditFilter{Actor: q.Actor, ActionPrefix: q.Action, TargetType: q.TargetType, From: q.From, To: q.To}, q.Cursor, auditLimit(q.Limit))
	if code, pb := h.tenancyProblem(ctx, err); code != 0 {
		return api.ListWorkspaceAuditEventsdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: pb}, nil
	} else if err != nil {
		return nil, err
	}
	return api.ListWorkspaceAuditEvents200JSONResponse(page), nil
}

func (h *handlers) ListInstanceAuditEvents(ctx context.Context, req api.ListInstanceAuditEventsRequestObject) (api.ListInstanceAuditEventsResponseObject, error) {
	p, pr, code := h.signedIn(ctx)
	if pr != nil {
		return api.ListInstanceAuditEventsdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: *pr}, nil
	}
	if err := h.Identity.RequireInstanceAdmin(ctx, p); err != nil {
		if code, pb := h.identityProblem(ctx, err); code != 0 {
			return api.ListInstanceAuditEventsdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: pb}, nil
		}
		return nil, err
	}
	q := req.Params
	page, err := h.tenancy.ListInstanceAuditEvents(ctx,
		tenancy.AuditFilter{Actor: q.Actor, ActionPrefix: q.Action, TargetType: q.TargetType, From: q.From, To: q.To}, q.Cursor, auditLimit(q.Limit))
	if code, pb := h.tenancyProblem(ctx, err); code != 0 {
		return api.ListInstanceAuditEventsdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: pb}, nil
	} else if err != nil {
		return nil, err
	}
	return api.ListInstanceAuditEvents200JSONResponse(page), nil
}

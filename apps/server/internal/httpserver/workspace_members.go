package httpserver

import (
	"context"

	"schoty/internal/access"
	"schoty/internal/api"
	"schoty/internal/tenancy"
)

func memberValue(m tenancy.Member) api.WorkspaceMember {
	return api.WorkspaceMember{UserId: m.UserID, Email: m.Email, DisplayName: m.DisplayName, Role: api.WorkspaceRole(m.Role), Active: m.Active, Kind: api.WorkspaceMemberKind(m.Kind)}
}

func (h *handlers) ListWorkspaceMembers(ctx context.Context, req api.ListWorkspaceMembersRequestObject) (api.ListWorkspaceMembersResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ListWorkspaceMembersdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	page, err := h.tenancy.ListWorkspaceMembers(ctx, p.UserID, req.Workspace, req.Params.Cursor, pageLimit(req.Params.Limit))
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.ListWorkspaceMembersdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	items := make([]api.WorkspaceMember, len(page.Items))
	for i, member := range page.Items {
		items[i] = memberValue(member)
	}
	return api.ListWorkspaceMembers200JSONResponse{
		Body:    api.WorkspaceMemberPage{Items: items, NextCursor: page.NextCursor},
		Headers: api.ListWorkspaceMembers200ResponseHeaders{ETag: versionTag(page.Version)},
	}, nil
}

func (h *handlers) ListWorkspacePeople(ctx context.Context, req api.ListWorkspacePeopleRequestObject) (api.ListWorkspacePeopleResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ListWorkspacePeopledefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	page, err := h.tenancy.ListWorkspacePeople(ctx, p.UserID, req.Workspace, req.Params.Cursor, pageLimit(req.Params.Limit))
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.ListWorkspacePeopledefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.ListWorkspacePeople200JSONResponse(page), nil
}

func (h *handlers) UpdateWorkspaceMember(ctx context.Context, req api.UpdateWorkspaceMemberRequestObject) (api.UpdateWorkspaceMemberResponseObject, error) {
	p, problem, status := h.recentlySignedIn(ctx)
	if problem != nil {
		return api.UpdateWorkspaceMemberdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	member, version, err := h.tenancy.UpdateWorkspaceMember(ctx, p.UserID, req.Workspace, req.User, tenancyMeta(ctx), access.WorkspaceRole(req.Body.Role), req.Params.IfMatch)
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.UpdateWorkspaceMemberdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.UpdateWorkspaceMember200JSONResponse{
		Body: memberValue(member), Headers: api.UpdateWorkspaceMember200ResponseHeaders{ETag: versionTag(version)},
	}, nil
}

func (h *handlers) RemoveWorkspaceMember(ctx context.Context, req api.RemoveWorkspaceMemberRequestObject) (api.RemoveWorkspaceMemberResponseObject, error) {
	p, problem, status := h.recentlySignedIn(ctx)
	if problem != nil {
		return api.RemoveWorkspaceMemberdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	version, err := h.tenancy.RemoveWorkspaceMember(ctx, p.UserID, req.Workspace, req.User, tenancyMeta(ctx), req.Params.IfMatch)
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.RemoveWorkspaceMemberdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.RemoveWorkspaceMember204Response{Headers: api.RemoveWorkspaceMember204ResponseHeaders{ETag: versionTag(version)}}, nil
}

func (h *handlers) ListAssignableUsers(ctx context.Context, req api.ListAssignableUsersRequestObject) (api.ListAssignableUsersResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ListAssignableUsersdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	page, err := h.tenancy.ListAssignableUsers(ctx, p.UserID, req.Workspace, req.Project, req.Params.Cursor, pageLimit(req.Params.Limit))
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.ListAssignableUsersdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.ListAssignableUsers200JSONResponse(page), nil
}

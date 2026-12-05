package httpserver

import (
	"context"

	"schoty/internal/access"
	"schoty/internal/api"
	"schoty/internal/tenancy"
)

func memberValue(m tenancy.Member) api.OrgMember {
	return api.OrgMember{UserId: m.UserID, Email: m.Email, DisplayName: m.DisplayName, Role: api.OrgRole(m.Role), Active: m.Active, Kind: api.OrgMemberKind(m.Kind)}
}

func (h *handlers) ListOrganizationMembers(ctx context.Context, req api.ListOrganizationMembersRequestObject) (api.ListOrganizationMembersResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ListOrganizationMembersdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	page, err := h.tenancy.ListOrganizationMembers(ctx, p.UserID, req.Org, req.Params.Cursor, pageLimit(req.Params.Limit))
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.ListOrganizationMembersdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	items := make([]api.OrgMember, len(page.Items))
	for i, member := range page.Items {
		items[i] = memberValue(member)
	}
	return api.ListOrganizationMembers200JSONResponse{
		Body:    api.OrgMemberPage{Items: items, NextCursor: page.NextCursor},
		Headers: api.ListOrganizationMembers200ResponseHeaders{ETag: versionTag(page.Version)},
	}, nil
}

func (h *handlers) UpdateOrganizationMember(ctx context.Context, req api.UpdateOrganizationMemberRequestObject) (api.UpdateOrganizationMemberResponseObject, error) {
	p, problem, status := h.recentlySignedIn(ctx)
	if problem != nil {
		return api.UpdateOrganizationMemberdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	member, version, err := h.tenancy.UpdateOrganizationMember(ctx, p.UserID, req.Org, req.User, tenancyMeta(ctx), access.OrgRole(req.Body.Role), req.Params.IfMatch)
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.UpdateOrganizationMemberdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.UpdateOrganizationMember200JSONResponse{
		Body: memberValue(member), Headers: api.UpdateOrganizationMember200ResponseHeaders{ETag: versionTag(version)},
	}, nil
}

func (h *handlers) RemoveOrganizationMember(ctx context.Context, req api.RemoveOrganizationMemberRequestObject) (api.RemoveOrganizationMemberResponseObject, error) {
	p, problem, status := h.recentlySignedIn(ctx)
	if problem != nil {
		return api.RemoveOrganizationMemberdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	version, err := h.tenancy.RemoveOrganizationMember(ctx, p.UserID, req.Org, req.User, tenancyMeta(ctx), req.Params.IfMatch)
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.RemoveOrganizationMemberdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.RemoveOrganizationMember204Response{Headers: api.RemoveOrganizationMember204ResponseHeaders{ETag: versionTag(version)}}, nil
}

func (h *handlers) ListAssignableUsers(ctx context.Context, req api.ListAssignableUsersRequestObject) (api.ListAssignableUsersResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ListAssignableUsersdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	page, err := h.tenancy.ListAssignableUsers(ctx, p.UserID, req.Org, req.Project, req.Params.Cursor, pageLimit(req.Params.Limit))
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.ListAssignableUsersdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.ListAssignableUsers200JSONResponse(page), nil
}

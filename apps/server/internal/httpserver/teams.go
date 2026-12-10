package httpserver

import (
	"context"

	"schoty/internal/api"
	"schoty/internal/db/sqlcdb"
	"schoty/internal/tenancy"
)

func teamValue(t sqlcdb.Team) api.Team {
	return api.Team{Id: t.ID, Name: t.Name, Slug: t.Slug, Version: t.Version}
}

func teamMemberValue(m tenancy.TeamMember) api.TeamMember {
	return api.TeamMember{UserId: m.UserID, DisplayName: m.DisplayName, Role: api.TeamRole(m.Role), Active: m.Active}
}

func (h *handlers) ListTeams(ctx context.Context, req api.ListTeamsRequestObject) (api.ListTeamsResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ListTeamsdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	page, err := h.tenancy.ListTeams(ctx, p.UserID, req.Workspace, req.Params.Cursor, pageLimit(req.Params.Limit))
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.ListTeamsdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	items := make([]api.Team, len(page.Items))
	for i, row := range page.Items {
		items[i] = teamValue(row)
	}
	return api.ListTeams200JSONResponse{Items: items, NextCursor: page.NextCursor}, nil
}

func (h *handlers) CreateTeam(ctx context.Context, req api.CreateTeamRequestObject) (api.CreateTeamResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.CreateTeamdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.CreateTeam(ctx, p.UserID, req.Workspace, tenancyMeta(ctx), req.Body.Slug, req.Body.Name)
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.CreateTeamdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.CreateTeam201JSONResponse{
		Body:    teamValue(row),
		Headers: api.CreateTeam201ResponseHeaders{ETag: versionTag(row.Version)},
	}, nil
}

func (h *handlers) GetTeam(ctx context.Context, req api.GetTeamRequestObject) (api.GetTeamResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.GetTeamdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.GetTeam(ctx, p.UserID, req.Workspace, req.Team)
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.GetTeamdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.GetTeam200JSONResponse{
		Body:    teamValue(row),
		Headers: api.GetTeam200ResponseHeaders{ETag: versionTag(row.Version)},
	}, nil
}

func (h *handlers) UpdateTeam(ctx context.Context, req api.UpdateTeamRequestObject) (api.UpdateTeamResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.UpdateTeamdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.UpdateTeam(ctx, p.UserID, req.Workspace, req.Team, tenancyMeta(ctx), req.Body.Name, req.Params.IfMatch)
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.UpdateTeamdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.UpdateTeam200JSONResponse{
		Body:    teamValue(row),
		Headers: api.UpdateTeam200ResponseHeaders{ETag: versionTag(row.Version)},
	}, nil
}

func (h *handlers) ListTeamMembers(ctx context.Context, req api.ListTeamMembersRequestObject) (api.ListTeamMembersResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ListTeamMembersdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	page, err := h.tenancy.ListTeamMembers(ctx, p.UserID, req.Workspace, req.Team, req.Params.Cursor, pageLimit(req.Params.Limit))
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.ListTeamMembersdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	items := make([]api.TeamMember, len(page.Items))
	for i, row := range page.Items {
		items[i] = teamMemberValue(row)
	}
	return api.ListTeamMembers200JSONResponse{
		Body:    api.TeamMemberPage{Items: items, NextCursor: page.NextCursor},
		Headers: api.ListTeamMembers200ResponseHeaders{ETag: versionTag(page.Version)},
	}, nil
}

func (h *handlers) SetTeamMember(ctx context.Context, req api.SetTeamMemberRequestObject) (api.SetTeamMemberResponseObject, error) {
	p, problem, status := h.recentlySignedIn(ctx)
	if problem != nil {
		return api.SetTeamMemberdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, version, err := h.tenancy.SetTeamMember(ctx, p.UserID, req.Workspace, req.Team, req.TeamUser, tenancyMeta(ctx), string(req.Body.Role), req.Params.IfMatch)
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.SetTeamMemberdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.SetTeamMember200JSONResponse{
		Body:    teamMemberValue(row),
		Headers: api.SetTeamMember200ResponseHeaders{ETag: versionTag(version)},
	}, nil
}

func (h *handlers) RemoveTeamMember(ctx context.Context, req api.RemoveTeamMemberRequestObject) (api.RemoveTeamMemberResponseObject, error) {
	p, problem, status := h.recentlySignedIn(ctx)
	if problem != nil {
		return api.RemoveTeamMemberdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	version, err := h.tenancy.RemoveTeamMember(ctx, p.UserID, req.Workspace, req.Team, req.TeamUser, tenancyMeta(ctx), req.Params.IfMatch)
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.RemoveTeamMemberdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.RemoveTeamMember204Response{Headers: api.RemoveTeamMember204ResponseHeaders{ETag: versionTag(version)}}, nil
}

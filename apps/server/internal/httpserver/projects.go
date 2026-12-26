package httpserver

import (
	"context"

	"schoty/internal/api"
	"schoty/internal/db/sqlcdb"
	"schoty/internal/tenancy"
)

func projectValue(p tenancy.Project) api.Project {
	return api.Project{Id: p.ID, Slug: p.Slug, Key: p.Key, Name: p.Name,
		Visibility: api.ProjectVisibility(p.Visibility), Version: p.Version, ArchivedAt: p.ArchivedAt, DefaultAssigneeId: p.DefaultAssigneeID,
		Capabilities: api.ProjectCapabilities{Administer: p.Policy.CanAdminister(), MutateIssues: p.Policy.CanMutateIssues(), Comment: p.Policy.CanComment()},
	}
}

func grantValue(g sqlcdb.ProjectGrant) api.ProjectGrant {
	return api.ProjectGrant{Id: g.ID, UserId: g.UserID, Role: api.ProjectGrantRole(g.Role)}
}

func (h *handlers) ListProjects(ctx context.Context, req api.ListProjectsRequestObject) (api.ListProjectsResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ListProjectsdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	includeArchived := req.Params.IncludeArchived != nil && *req.Params.IncludeArchived
	page, err := h.tenancy.ListProjects(ctx, p.UserID, req.Workspace, req.Params.Cursor, pageLimit(req.Params.Limit), includeArchived)
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.ListProjectsdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	items := make([]api.Project, len(page.Items))
	for i, row := range page.Items {
		items[i] = projectValue(row)
	}
	return api.ListProjects200JSONResponse{Items: items, NextCursor: page.NextCursor}, nil
}

func (h *handlers) CreateProject(ctx context.Context, req api.CreateProjectRequestObject) (api.CreateProjectResponseObject, error) {
	p, problem, status := h.recentlySignedIn(ctx)
	if problem != nil {
		return api.CreateProjectdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	input := tenancy.ProjectCreate{Slug: req.Body.Slug, Key: req.Body.Key, Name: req.Body.Name, Visibility: (*string)(req.Body.Visibility)}
	row, err := h.tenancy.CreateProject(ctx, p.UserID, req.Workspace, tenancyMeta(ctx), input)
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.CreateProjectdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.CreateProject201JSONResponse{
		Body:    projectValue(row),
		Headers: api.CreateProject201ResponseHeaders{ETag: versionTag(row.Version)},
	}, nil
}

func (h *handlers) GetProject(ctx context.Context, req api.GetProjectRequestObject) (api.GetProjectResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.GetProjectdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.GetProject(ctx, p.UserID, req.Workspace, req.Project)
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.GetProjectdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.GetProject200JSONResponse{
		Body:    projectValue(row),
		Headers: api.GetProject200ResponseHeaders{ETag: versionTag(row.Version)},
	}, nil
}

func (h *handlers) UpdateProject(ctx context.Context, req api.UpdateProjectRequestObject) (api.UpdateProjectResponseObject, error) {
	p, problem, status := h.recentlySignedIn(ctx)
	if problem != nil {
		return api.UpdateProjectdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	input := tenancy.ProjectUpdate{Name: req.Body.Name, Visibility: (*string)(req.Body.Visibility)}
	// Omitted keeps the default assignee; null clears it (ADR 0204).
	if user := req.Body.DefaultAssigneeId; user.IsNull() {
		input.DefaultAssignee = &tenancy.DefaultAssigneeChange{}
	} else if id, err := user.Get(); err == nil {
		input.DefaultAssignee = &tenancy.DefaultAssigneeChange{ID: &id}
	}
	row, err := h.tenancy.UpdateProject(ctx, p.UserID, req.Workspace, req.Project, tenancyMeta(ctx), input, req.Params.IfMatch)
	if code, problem := h.fieldsProblem(ctx, err, "Check the project settings."); code != 0 {
		return api.UpdateProjectdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.UpdateProject200JSONResponse{
		Body:    projectValue(row),
		Headers: api.UpdateProject200ResponseHeaders{ETag: versionTag(row.Version)},
	}, nil
}

func (h *handlers) ArchiveProject(ctx context.Context, req api.ArchiveProjectRequestObject) (api.ArchiveProjectResponseObject, error) {
	p, problem, status := h.recentlySignedIn(ctx)
	if problem != nil {
		return api.ArchiveProjectdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.SetProjectArchived(ctx, p.UserID, req.Workspace, req.Project, tenancyMeta(ctx), true, req.Params.IfMatch)
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.ArchiveProjectdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.ArchiveProject200JSONResponse{
		Body:    projectValue(row),
		Headers: api.ArchiveProject200ResponseHeaders{ETag: versionTag(row.Version)},
	}, nil
}

func (h *handlers) RestoreProject(ctx context.Context, req api.RestoreProjectRequestObject) (api.RestoreProjectResponseObject, error) {
	p, problem, status := h.recentlySignedIn(ctx)
	if problem != nil {
		return api.RestoreProjectdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, err := h.tenancy.SetProjectArchived(ctx, p.UserID, req.Workspace, req.Project, tenancyMeta(ctx), false, req.Params.IfMatch)
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.RestoreProjectdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.RestoreProject200JSONResponse{
		Body:    projectValue(row),
		Headers: api.RestoreProject200ResponseHeaders{ETag: versionTag(row.Version)},
	}, nil
}

func (h *handlers) ListProjectGrants(ctx context.Context, req api.ListProjectGrantsRequestObject) (api.ListProjectGrantsResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ListProjectGrantsdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	page, err := h.tenancy.ListProjectGrants(ctx, p.UserID, req.Workspace, req.Project, req.Params.Cursor, pageLimit(req.Params.Limit))
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.ListProjectGrantsdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	items := make([]api.ProjectGrant, len(page.Items))
	for i, row := range page.Items {
		items[i] = grantValue(row)
		if name, ok := page.Plugins[row.UserID]; ok {
			items[i].PluginName = &name
		}
	}
	return api.ListProjectGrants200JSONResponse{
		Body:    api.ProjectGrantPage{Items: items, NextCursor: page.NextCursor},
		Headers: api.ListProjectGrants200ResponseHeaders{ETag: versionTag(page.Version)},
	}, nil
}

func (h *handlers) CreateProjectGrant(ctx context.Context, req api.CreateProjectGrantRequestObject) (api.CreateProjectGrantResponseObject, error) {
	p, problem, status := h.recentlySignedIn(ctx)
	if problem != nil {
		return api.CreateProjectGrantdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	input := sqlcdb.InsertProjectGrantParams{WorkspaceID: req.Workspace, ProjectID: req.Project, UserID: req.Body.UserId, Role: string(req.Body.Role)}
	row, version, err := h.tenancy.CreateProjectGrant(ctx, p.UserID, input, tenancyMeta(ctx), req.Params.IfMatch)
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.CreateProjectGrantdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.CreateProjectGrant201JSONResponse{
		Body:    grantValue(row),
		Headers: api.CreateProjectGrant201ResponseHeaders{ETag: versionTag(version)},
	}, nil
}

func (h *handlers) RevokeProjectGrant(ctx context.Context, req api.RevokeProjectGrantRequestObject) (api.RevokeProjectGrantResponseObject, error) {
	p, problem, status := h.recentlySignedIn(ctx)
	if problem != nil {
		return api.RevokeProjectGrantdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	version, err := h.tenancy.RevokeProjectGrant(ctx, p.UserID, req.Workspace, req.Project, req.Grant, tenancyMeta(ctx), req.Params.IfMatch)
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.RevokeProjectGrantdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.RevokeProjectGrant204Response{Headers: api.RevokeProjectGrant204ResponseHeaders{ETag: versionTag(version)}}, nil
}

func (h *handlers) UpdateProjectGrant(ctx context.Context, req api.UpdateProjectGrantRequestObject) (api.UpdateProjectGrantResponseObject, error) {
	p, problem, status := h.recentlySignedIn(ctx)
	if problem != nil {
		return api.UpdateProjectGrantdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	row, version, err := h.tenancy.UpdateProjectGrant(ctx, p.UserID, req.Workspace, req.Project, req.Grant, string(req.Body.Role), tenancyMeta(ctx), req.Params.IfMatch)
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.UpdateProjectGrantdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.UpdateProjectGrant200JSONResponse{
		Body:    grantValue(row),
		Headers: api.UpdateProjectGrant200ResponseHeaders{ETag: versionTag(version)},
	}, nil
}

func (h *handlers) ListGrantableUsers(ctx context.Context, req api.ListGrantableUsersRequestObject) (api.ListGrantableUsersResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ListGrantableUsersdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	page, err := h.tenancy.ListGrantableUsers(ctx, p.UserID, req.Workspace, req.Project, req.Params.Cursor, pageLimit(req.Params.Limit))
	if code, problem := h.tenancyProblem(ctx, err); code != 0 {
		return api.ListGrantableUsersdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.ListGrantableUsers200JSONResponse(page), nil
}

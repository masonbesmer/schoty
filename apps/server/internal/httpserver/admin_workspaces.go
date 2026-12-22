package httpserver

import (
	"context"
	"time"

	"github.com/google/uuid"

	"schoty/internal/api"
	"schoty/internal/identity"
)

type adminWorkspaceRow = struct {
	DeletedAt *time.Time `json:"deletedAt,omitempty"`

	// DeletedById Who deleted the workspace (ADR 0104); absent when it is not deleted or that account is gone.
	DeletedById *uuid.UUID `json:"deletedById,omitempty"`

	// DeletedByName That person's display name.
	DeletedByName *string   `json:"deletedByName,omitempty"`
	Id            uuid.UUID `json:"id"`
	IsMember      bool      `json:"isMember"`
	Name          string    `json:"name"`
	Slug          string    `json:"slug"`
}

// admin returns the signed-in instance administrator, or a problem.
func (h *handlers) admin(ctx context.Context) (identity.Principal, *api.Problem, int, error) {
	p, pr, status := h.signedIn(ctx)
	if pr != nil {
		return p, pr, status, nil
	}
	if err := h.Identity.RequireInstanceAdmin(ctx, p); err != nil {
		if code, pb := h.identityProblem(ctx, err); code != 0 {
			return p, &pb, code, nil
		}
		return p, nil, 0, err
	}
	return p, nil, 0, nil
}

// problemOf maps a tenancy or identity error to a problem; code 0 means a 500.
func (h *handlers) problemOf(ctx context.Context, err error) (int, api.Problem) {
	if code, pb := h.tenancyProblem(ctx, err); code != 0 {
		return code, pb
	}
	return h.identityProblem(ctx, err)
}

func (h *handlers) ListAllWorkspaces(ctx context.Context, req api.ListAllWorkspacesRequestObject) (api.ListAllWorkspacesResponseObject, error) {
	fail := func(code int, p api.Problem) (api.ListAllWorkspacesResponseObject, error) {
		return api.ListAllWorkspacesdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: p}, nil
	}
	p, pr, status, err := h.admin(ctx)
	if pr != nil || err != nil {
		return fail(status, deref(pr))
	}
	rows, next, err := h.tenancy.ListAllWorkspaces(ctx, p.UserID, req.Params.Cursor, pageLimit(req.Params.Limit))
	if code, pb := h.tenancyProblem(ctx, err); code != 0 {
		return fail(code, pb)
	} else if err != nil {
		return nil, err
	}
	page := api.AdminWorkspacePage{NextCursor: next, Items: make([]adminWorkspaceRow, 0, len(rows))}
	for _, r := range rows {
		page.Items = append(page.Items, adminWorkspaceRow{DeletedAt: r.DeletedAt, DeletedById: r.DeletedByID, DeletedByName: r.DeletedByName,
			Id: r.ID, IsMember: r.IsMember, Name: r.Name, Slug: r.Slug})
	}
	return api.ListAllWorkspaces200JSONResponse(page), nil
}

// recentAdmin is admin plus recent authentication, for changes.
func (h *handlers) recentAdmin(ctx context.Context) (identity.Principal, *api.Problem, int, error) {
	p, pr, status, err := h.admin(ctx)
	if pr != nil || err != nil {
		return p, pr, status, err
	}
	if err := h.Identity.RequireRecentAuth(p); err != nil {
		code, pb := h.identityProblem(ctx, err)
		return p, &pb, code, nil
	}
	return p, nil, 0, nil
}

// done runs an action and answers 204, a mapped problem, or a 500.
func done[R any](ctx context.Context, h *handlers, pr *api.Problem, status int, err error, act func() error, ok R, fail func(int, api.Problem) R) (R, error) {
	var zero R
	if err != nil {
		return zero, err
	}
	if pr != nil {
		return fail(status, *pr), nil
	}
	err = act()
	if code, pb := h.problemOf(ctx, err); code != 0 {
		return fail(code, pb), nil
	} else if err != nil {
		return zero, err
	}
	return ok, nil
}

func (h *handlers) JoinWorkspaceAsAdmin(ctx context.Context, req api.JoinWorkspaceAsAdminRequestObject) (api.JoinWorkspaceAsAdminResponseObject, error) {
	p, pr, status, err := h.recentAdmin(ctx)
	return done(ctx, h, pr, status, err, func() error { return h.tenancy.JoinWorkspace(ctx, p.UserID, req.Workspace, tenancyMeta(ctx)) },
		api.JoinWorkspaceAsAdminResponseObject(api.JoinWorkspaceAsAdmin204Response{}),
		func(c int, b api.Problem) api.JoinWorkspaceAsAdminResponseObject {
			return api.JoinWorkspaceAsAdmindefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: b}
		})
}

func (h *handlers) RestoreWorkspace(ctx context.Context, req api.RestoreWorkspaceRequestObject) (api.RestoreWorkspaceResponseObject, error) {
	p, pr, status, err := h.recentAdmin(ctx)
	return done(ctx, h, pr, status, err, func() error { return h.tenancy.RestoreWorkspace(ctx, p.UserID, req.Workspace, tenancyMeta(ctx)) },
		api.RestoreWorkspaceResponseObject(api.RestoreWorkspace204Response{}),
		func(c int, b api.Problem) api.RestoreWorkspaceResponseObject {
			return api.RestoreWorkspacedefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: b}
		})
}

func (h *handlers) PurgeWorkspace(ctx context.Context, req api.PurgeWorkspaceRequestObject) (api.PurgeWorkspaceResponseObject, error) {
	p, pr, status, err := h.recentAdmin(ctx)
	return done(ctx, h, pr, status, err, func() error { return h.tenancy.PurgeWorkspace(ctx, p.UserID, req.Workspace, tenancyMeta(ctx)) },
		api.PurgeWorkspaceResponseObject(api.PurgeWorkspace204Response{}),
		func(c int, b api.Problem) api.PurgeWorkspaceResponseObject {
			return api.PurgeWorkspacedefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: b}
		})
}

func (h *handlers) PurgeProject(ctx context.Context, req api.PurgeProjectRequestObject) (api.PurgeProjectResponseObject, error) {
	p, pr, status := h.recentlySignedIn(ctx)
	return done(ctx, h, pr, status, nil, func() error {
		return h.tenancy.PurgeProject(ctx, p.UserID, req.Workspace, req.Project, tenancyMeta(ctx))
	},
		api.PurgeProjectResponseObject(api.PurgeProject204Response{}),
		func(c int, b api.Problem) api.PurgeProjectResponseObject {
			return api.PurgeProjectdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: b}
		})
}

func (h *handlers) DeleteWorkspace(ctx context.Context, req api.DeleteWorkspaceRequestObject) (api.DeleteWorkspaceResponseObject, error) {
	p, pr, status := h.recentlySignedIn(ctx)
	return done(ctx, h, pr, status, nil, func() error { return h.tenancy.DeleteWorkspace(ctx, p.UserID, req.Workspace, tenancyMeta(ctx)) },
		api.DeleteWorkspaceResponseObject(api.DeleteWorkspace204Response{}),
		func(c int, b api.Problem) api.DeleteWorkspaceResponseObject {
			return api.DeleteWorkspacedefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: b}
		})
}

func (h *handlers) DeleteProject(ctx context.Context, req api.DeleteProjectRequestObject) (api.DeleteProjectResponseObject, error) {
	p, pr, status := h.recentlySignedIn(ctx)
	return done(ctx, h, pr, status, nil, func() error {
		return h.tenancy.DeleteProject(ctx, p.UserID, req.Workspace, req.Project, tenancyMeta(ctx))
	},
		api.DeleteProjectResponseObject(api.DeleteProject204Response{}),
		func(c int, b api.Problem) api.DeleteProjectResponseObject {
			return api.DeleteProjectdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: b}
		})
}

func (h *handlers) UndeleteProject(ctx context.Context, req api.UndeleteProjectRequestObject) (api.UndeleteProjectResponseObject, error) {
	p, pr, status := h.recentlySignedIn(ctx)
	return done(ctx, h, pr, status, nil, func() error {
		return h.tenancy.RestoreProject(ctx, p.UserID, req.Workspace, req.Project, tenancyMeta(ctx))
	},
		api.UndeleteProjectResponseObject(api.UndeleteProject204Response{}),
		func(c int, b api.Problem) api.UndeleteProjectResponseObject {
			return api.UndeleteProjectdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: b}
		})
}

func (h *handlers) ListDeletedProjects(ctx context.Context, req api.ListDeletedProjectsRequestObject) (api.ListDeletedProjectsResponseObject, error) {
	fail := func(code int, p api.Problem) (api.ListDeletedProjectsResponseObject, error) {
		return api.ListDeletedProjectsdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: p}, nil
	}
	p, pr, status := h.signedIn(ctx)
	if pr != nil {
		return fail(status, *pr)
	}
	rows, err := h.tenancy.DeletedProjects(ctx, p.UserID, req.Workspace)
	if code, pb := h.tenancyProblem(ctx, err); code != 0 {
		return fail(code, pb)
	} else if err != nil {
		return nil, err
	}
	var out api.ListDeletedProjects200JSONResponse
	out.Items = make([]struct {
		DeletedAt time.Time `json:"deletedAt"`
		Id        uuid.UUID `json:"id"`
		Key       string    `json:"key"`
		Name      string    `json:"name"`
	}, 0, len(rows))
	for _, r := range rows {
		out.Items = append(out.Items, struct {
			DeletedAt time.Time `json:"deletedAt"`
			Id        uuid.UUID `json:"id"`
			Key       string    `json:"key"`
			Name      string    `json:"name"`
		}{r.DeletedAt, r.ID, r.Key, r.Name})
	}
	return out, nil
}

func (h *handlers) ChangeMyPassword(ctx context.Context, req api.ChangeMyPasswordRequestObject) (api.ChangeMyPasswordResponseObject, error) {
	p, pr, status := h.signedIn(ctx)
	current := ""
	if req.Body.CurrentPassword != nil {
		current = *req.Body.CurrentPassword
	}
	return done(ctx, h, pr, status, nil, func() error { return h.Identity.ChangePassword(ctx, metaFrom(ctx), p, current, req.Body.NewPassword) },
		api.ChangeMyPasswordResponseObject(api.ChangeMyPassword204Response{}),
		func(c int, b api.Problem) api.ChangeMyPasswordResponseObject {
			if b.Code == "invalid_credentials" { // the form asks for no email (QA A01-4)
				b.Title = "Your current password is incorrect."
			}
			if b.FieldErrors != nil { // the request field is newPassword (QA A01-12)
				renamed := make([]api.FieldError, len(*b.FieldErrors))
				copy(renamed, *b.FieldErrors)
				for i := range renamed {
					if renamed[i].Field == "password" {
						renamed[i].Field = "newPassword"
					}
				}
				b.FieldErrors = &renamed
			}
			return api.ChangeMyPassworddefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: b}
		})
}

func (h *handlers) ListUsers(ctx context.Context, req api.ListUsersRequestObject) (api.ListUsersResponseObject, error) {
	fail := func(code int, p api.Problem) (api.ListUsersResponseObject, error) {
		return api.ListUsersdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: p}, nil
	}
	p, pr, status := h.signedIn(ctx)
	if pr != nil {
		return fail(status, *pr)
	}
	limit := pageLimit(req.Params.Limit)
	if limit < 1 || limit > 100 {
		return fail(400, h.prob(ctx, 400, "invalid_page", "Use a valid cursor and a limit from 1 to 100."))
	}
	after := uuid.Nil
	if c := req.Params.Cursor; c != nil {
		var err error
		if after, err = uuid.Parse(*c); err != nil {
			return fail(400, h.prob(ctx, 400, "invalid_page", "Use a valid cursor and a limit from 1 to 100."))
		}
	}
	rows, err := h.Identity.AdminUsers(ctx, p, after, limit+1)
	if code, pb := h.identityProblem(ctx, err); code != 0 {
		return fail(code, pb)
	} else if err != nil {
		return nil, err
	}
	var page api.AdminUserPage
	if len(rows) > int(limit) {
		rows = rows[:limit]
		next := rows[limit-1].ID.String()
		page.NextCursor = &next
	}
	page.Items = make([]api.AdminUser, 0, len(rows))
	for _, u := range rows {
		page.Items = append(page.Items, api.AdminUser{Id: u.ID, Email: u.Email, DisplayName: u.Name, Status: api.AdminUserStatus(u.Status),
			IsInstanceAdmin: u.IsInstanceAdmin, HasPassword: u.HasPassword, SsoLinked: u.SSOLinked, Totp: u.TOTP, Passkeys: u.Passkeys, CreatedAt: u.CreatedAt,
			ImportPlaceholder: new(u.ImportPlaceholder)})
	}
	return api.ListUsers200JSONResponse(page), nil
}

func (h *handlers) UpdateUser(ctx context.Context, req api.UpdateUserRequestObject) (api.UpdateUserResponseObject, error) {
	p, pr, status := h.signedIn(ctx)
	b := req.Body
	in := identity.AdminUserUpdate{DisplayName: b.DisplayName, Email: b.Email, IsInstanceAdmin: b.IsInstanceAdmin}
	if b.Status != nil {
		s := string(*b.Status)
		in.Status = &s
	}
	return done(ctx, h, pr, status, nil, func() error { return h.Identity.AdminUpdateUser(ctx, metaFrom(ctx), p, req.User, in) },
		api.UpdateUserResponseObject(api.UpdateUser204Response{}),
		func(c int, b api.Problem) api.UpdateUserResponseObject {
			return api.UpdateUserdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: b}
		})
}

func (h *handlers) SetUserPassword(ctx context.Context, req api.SetUserPasswordRequestObject) (api.SetUserPasswordResponseObject, error) {
	p, pr, status := h.signedIn(ctx)
	return done(ctx, h, pr, status, nil, func() error { return h.Identity.AdminSetPassword(ctx, metaFrom(ctx), p, req.User, req.Body.Password) },
		api.SetUserPasswordResponseObject(api.SetUserPassword204Response{}),
		func(c int, b api.Problem) api.SetUserPasswordResponseObject {
			return api.SetUserPassworddefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: b}
		})
}

func (h *handlers) SignOutUser(ctx context.Context, req api.SignOutUserRequestObject) (api.SignOutUserResponseObject, error) {
	p, pr, status := h.signedIn(ctx)
	return done(ctx, h, pr, status, nil, func() error { return h.Identity.AdminSignOut(ctx, metaFrom(ctx), p, req.User) },
		api.SignOutUserResponseObject(api.SignOutUser204Response{}),
		func(c int, b api.Problem) api.SignOutUserResponseObject {
			return api.SignOutUserdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: b}
		})
}

func (h *handlers) ResetUserTwoFactor(ctx context.Context, req api.ResetUserTwoFactorRequestObject) (api.ResetUserTwoFactorResponseObject, error) {
	p, pr, status := h.signedIn(ctx)
	return done(ctx, h, pr, status, nil, func() error { return h.Identity.AdminResetTwoFactor(ctx, metaFrom(ctx), p, req.User) },
		api.ResetUserTwoFactorResponseObject(api.ResetUserTwoFactor204Response{}),
		func(c int, b api.Problem) api.ResetUserTwoFactorResponseObject {
			return api.ResetUserTwoFactordefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: b}
		})
}

func (h *handlers) UnlinkUserSSO(ctx context.Context, req api.UnlinkUserSSORequestObject) (api.UnlinkUserSSOResponseObject, error) {
	p, pr, status := h.signedIn(ctx)
	return done(ctx, h, pr, status, nil, func() error { return h.Identity.AdminUnlinkSSO(ctx, metaFrom(ctx), p, req.User) },
		api.UnlinkUserSSOResponseObject(api.UnlinkUserSSO204Response{}),
		func(c int, b api.Problem) api.UnlinkUserSSOResponseObject {
			return api.UnlinkUserSSOdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: b}
		})
}

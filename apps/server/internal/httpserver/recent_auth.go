package httpserver

import (
	"context"
	"errors"

	"schoty/internal/api"
	"schoty/internal/identity"
	"schoty/internal/tenancy"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

const projectRoutePrefix = workspaceRoutePrefix + "/projects/{project}"

// recentAuthPermission is the permission behind each operation that needs a recent sign-in. A caller
// without one hears first that the workspace or project is not theirs (404) or that their role may not
// do this (403), and is asked for the password only when it would help (docs/03-security.md, "Order of
// checks"; ADR 0174). It decides nothing else: the operation still makes both checks itself, and an
// operation missing here simply asks for the password first.
var recentAuthPermission = map[string]tenancy.Permission{
	"DELETE " + workspaceRoutePrefix:                                                tenancy.DeleteWorkspaces,
	"GET " + workspaceRoutePrefix + "/export":                                       tenancy.ManageWorkspace,
	"POST " + workspaceRoutePrefix + "/projects":                                    tenancy.ManageWorkspace,
	"DELETE " + projectRoutePrefix:                                                  tenancy.DeleteProjects,
	"POST " + projectRoutePrefix + "/undelete":                                      tenancy.DeleteProjects,
	"POST " + projectRoutePrefix + "/purge":                                         tenancy.DeleteWorkspaces,
	"PATCH " + projectRoutePrefix:                                                   tenancy.ManageProject,
	"POST " + projectRoutePrefix + "/archive":                                       tenancy.ManageProject,
	"POST " + projectRoutePrefix + "/restore":                                       tenancy.ManageProject,
	"POST " + projectRoutePrefix + "/grants":                                        tenancy.ManageProject,
	"PATCH " + projectRoutePrefix + "/grants/{grant}":                               tenancy.ManageProject,
	"DELETE " + projectRoutePrefix + "/grants/{grant}":                              tenancy.ManageProject,
	"PUT " + projectRoutePrefix + "/issue-types/{typeId}":                           tenancy.ManageProject,
	"PUT " + projectRoutePrefix + "/issue-types/{typeId}/workflow":                  tenancy.ManageProject,
	"POST " + projectRoutePrefix + "/publications":                                  tenancy.ManageProject,
	"POST " + projectRoutePrefix + "/publications/{publication}/rotate-token":       tenancy.ManageProject,
	"POST " + workspaceRoutePrefix + "/invites":                                     tenancy.ManageWorkspace,
	"DELETE " + workspaceRoutePrefix + "/invites/{invite}":                          tenancy.ManageWorkspace,
	"POST " + workspaceRoutePrefix + "/invites/{invite}/renew":                      tenancy.ManageWorkspace,
	"PATCH " + workspaceRoutePrefix + "/members/{user}":                             tenancy.ManageWorkspace,
	"DELETE " + workspaceRoutePrefix + "/members/{user}":                            tenancy.ManageWorkspace,
	"POST " + workspaceRoutePrefix + "/fields":                                      tenancy.ManageWorkspace,
	"PUT " + workspaceRoutePrefix + "/fields/{field}":                               tenancy.ManageWorkspace,
	"POST " + workspaceRoutePrefix + "/issue-types":                                 tenancy.ManageWorkspace,
	"PUT " + workspaceRoutePrefix + "/issue-types/{typeId}":                         tenancy.ManageWorkspace,
	"POST " + workspaceRoutePrefix + "/workflows":                                   tenancy.ManageWorkspace,
	"POST " + workspaceRoutePrefix + "/workflows/{workflow}/draft":                  tenancy.ManageWorkspace,
	"PUT " + workspaceRoutePrefix + "/workflows/{workflow}/draft":                   tenancy.ManageWorkspace,
	"DELETE " + workspaceRoutePrefix + "/workflows/{workflow}/draft":                tenancy.ManageWorkspace,
	"PUT " + workspaceRoutePrefix + "/workflows/{workflow}/settings":                tenancy.ManageWorkspace,
	"POST " + workspaceRoutePrefix + "/workflows/{workflow}/publish":                tenancy.ManageWorkspace,
	"POST " + workspaceRoutePrefix + "/plugins":                                     tenancy.ManageWorkspace,
	"PATCH " + workspaceRoutePrefix + "/plugins/{install}":                          tenancy.ManageWorkspace,
	"DELETE " + workspaceRoutePrefix + "/plugins/{install}":                         tenancy.ManageWorkspace,
	"POST " + workspaceRoutePrefix + "/plugins/{install}/rotate-secret":             tenancy.ManageWorkspace,
	"POST " + workspaceRoutePrefix + "/model-providers":                             tenancy.ManageWorkspace,
	"PATCH " + workspaceRoutePrefix + "/model-providers/{provider}":                 tenancy.ManageWorkspace,
	"DELETE " + workspaceRoutePrefix + "/model-providers/{provider}":                tenancy.ManageWorkspace,
	"POST " + workspaceRoutePrefix + "/budgets":                                     tenancy.ManageWorkspace,
	"PUT " + workspaceRoutePrefix + "/budgets/{budget}":                             tenancy.ManageWorkspace,
	"DELETE " + workspaceRoutePrefix + "/budgets/{budget}":                          tenancy.ManageWorkspace,
	"POST " + workspaceRoutePrefix + "/git/connections":                             tenancy.ManageWorkspace,
	"PATCH " + workspaceRoutePrefix + "/git/connections/{connection}":               tenancy.ManageWorkspace,
	"DELETE " + workspaceRoutePrefix + "/git/connections/{connection}":              tenancy.ManageWorkspace,
	"POST " + workspaceRoutePrefix + "/service-identities/{serviceIdentity}/tokens": tenancy.ManageWorkspace,
	"POST " + workspaceRoutePrefix + "/me/api-tokens":                               tenancy.ReadWorkspace,
}

// recentlySignedIn is signedIn for an operation that also needs recent authentication.
func (h *handlers) recentlySignedIn(ctx context.Context) (identity.Principal, *api.Problem, int) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return p, problem, status
	}
	err := h.Identity.RequireRecentAuth(p)
	if err == nil {
		return p, nil, 0
	}
	if refused := h.notPermitted(ctx, p); refused != nil {
		err = refused
	}
	status, pb := h.tenancyProblem(ctx, err)
	return p, &pb, status
}

// notPermitted is the refusal the caller gets whether or not they confirm their password, nil when
// there is none.
func (h *handlers) notPermitted(ctx context.Context, p identity.Principal) error {
	route := chi.RouteContext(ctx)
	if route == nil {
		return nil
	}
	need, ok := recentAuthPermission[route.RouteMethod+" "+route.RoutePattern()]
	workspace, err := uuid.Parse(route.URLParam("workspace"))
	if !ok || err != nil {
		return nil
	}
	project, _ := uuid.Parse(route.URLParam("project"))
	if user, err := uuid.Parse(route.URLParam("user")); err == nil && user == p.UserID && route.RouteMethod == "DELETE" {
		need = tenancy.ReadWorkspace // anyone may leave
	}
	err = h.tenancy.CheckPermission(ctx, p.UserID, workspace, project, need)
	if errors.Is(err, tenancy.ErrNotFound) || errors.Is(err, tenancy.ErrForbidden) {
		return err
	}
	if err != nil {
		h.Log.Log(ctx, failureLevel(ctx, err), "permission before recent sign-in", "err", err, "request_id", RequestID(ctx))
	}
	return nil
}

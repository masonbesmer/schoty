package httpserver

import (
	"errors"
	"net/http"

	"schoty/internal/tenancy"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

// admitBeforeInput lists the operations whose request body or query would otherwise be checked
// before the caller (QA A16-1): there the answer to a bad request must not come before the
// answer to the caller, so a signed-out caller gets 401 and a person who is not a member of the
// path's workspace (or a workspace that does not exist) gets 404, whatever the body says
// (docs/03-security.md, "Order of checks"). Every other operation reaches the caller check
// in its handler before reading its input.
var admitBeforeInput = map[string]bool{
	"POST " + workspaceRoutePrefix + "/issues/{issue}/git-links":                             true,
	"GET " + workspaceRoutePrefix + "/issues/{issue}/git-branches":                           true,
	"PATCH " + workspaceRoutePrefix + "/members/{user}":                                      true,
	"POST " + workspaceRoutePrefix + "/plugins":                                              true,
	"POST " + workspaceRoutePrefix + "/service-identities":                                   true,
	"POST " + workspaceRoutePrefix + "/service-identities/{serviceIdentity}/tokens":          true,
	"POST " + workspaceRoutePrefix + "/projects/{project}/pipelines":                         true,
	"PUT " + workspaceRoutePrefix + "/projects/{project}/pipelines/{pipeline}":               true,
	"POST " + workspaceRoutePrefix + "/budgets":                                              true,
	"PUT " + workspaceRoutePrefix + "/budgets/{budget}":                                      true,
	"POST " + workspaceRoutePrefix + "/invites":                                              true,
	"POST " + workspaceRoutePrefix + "/issues/bulk":                                          true,
	"GET " + workspaceRoutePrefix + "/schedule":                                              true,
	"GET " + workspaceRoutePrefix + "/dashboards/{dashboard}/data":                           true,
	"POST " + workspaceRoutePrefix + "/issues/{issue}/reschedule-preview":                    true,
	"PUT " + workspaceRoutePrefix + "/projects/{project}/publications/{publication}":         true,
	"POST " + workspaceRoutePrefix + "/projects/{project}/milestones":                        true,
	"PUT " + workspaceRoutePrefix + "/projects/{project}/milestones/{milestone}":             true,
	"POST " + workspaceRoutePrefix + "/projects/{project}/automations":                       true,
	"PUT " + workspaceRoutePrefix + "/projects/{project}/automations/{automation}":           true,
	"POST " + workspaceRoutePrefix + "/projects/{project}/automations/import":                true,
	"POST " + workspaceRoutePrefix + "/projects/{project}/recurrences/{recurrence}/catch-up": true,
	"PUT " + workspaceRoutePrefix + "/me/notification-rules/projects/{project}":              true,
	"GET " + workspaceRoutePrefix + "/me/dashboard":                                          true,
	"POST " + workspaceRoutePrefix + "/me/api-tokens":                                        true,
	"POST " + workspaceRoutePrefix + "/me/push-devices":                                      true,
	"POST " + workspaceRoutePrefix + "/agent-runs/{agentRun}/live-activity":                  true,
	"PUT " + workspaceRoutePrefix + "/issues/{issue}/attachments/{attachment}/content":       true,
	"POST " + workspaceRoutePrefix + "/views/{view}/background-image":                        true,
	"POST " + workspaceRoutePrefix + "/projects/{project}/imports/csv":                       true,
	"POST " + workspaceRoutePrefix + "/projects/{project}/imports/csv/preview":               true,
	"POST /api/v2/workspaces/import":                                                         true,
}

// admitCaller answers for the caller before the operations of admitBeforeInput read their
// input. It runs once the route is matched, after admitToken and enforceTwoFactor.
func (h *handlers) admitCaller(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		pattern := chi.RouteContext(r.Context()).RoutePattern()
		if !admitBeforeInput[r.Method+" "+pattern] {
			next.ServeHTTP(w, r)
			return
		}
		p, pr, status := h.signedIn(r.Context())
		if pr != nil {
			problem(w, r, status, pr.Code, pr.Title)
			return
		}
		if chi.URLParam(r, "workspace") == "" {
			next.ServeHTTP(w, r)
			return
		}
		workspace, err := uuid.Parse(chi.URLParam(r, "workspace"))
		if err != nil {
			problem(w, r, http.StatusNotFound, "not_found", "Not found.")
			return
		}
		if _, err := h.tenancy.GetWorkspace(r.Context(), p.UserID, workspace); errors.Is(err, tenancy.ErrNotFound) {
			problem(w, r, http.StatusNotFound, "not_found", "Not found.")
			return
		} else if err != nil {
			serverError(h.Log, w, r, "caller check", err)
			return
		}
		next.ServeHTTP(w, r)
	})
}

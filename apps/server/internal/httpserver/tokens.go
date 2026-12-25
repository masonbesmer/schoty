package httpserver

import (
	"context"
	"net/http"
	"slices"
	"time"

	"schoty/internal/identity"
	"schoty/internal/tenancy"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

// tokenOperations is the complete list of operations an API token may call, with the
// scope each needs (ADR 0044). Everything else — account, sessions, security, admin,
// workspace management, export/import, the event stream, and token management — is
// refused. The agent scope covers the agent protocol (V4-3, ADR 0046); the mcp scope
// admits a token to /mcp (V4-4, ADR 0047), whose tools need these scopes as well. The
// settings scope has its own list, settingsOperations (ADR 0201).
var tokenOperations = map[string]string{
	"GET /api/v4/workspaces/{workspace}":                                           tenancy.ScopeIssuesRead,
	"GET /api/v4/workspaces/{workspace}/projects":                                  tenancy.ScopeIssuesRead,
	"GET /api/v4/workspaces/{workspace}/projects/{project}":                        tenancy.ScopeIssuesRead,
	"GET /api/v4/workspaces/{workspace}/projects/{project}/issue-types":            tenancy.ScopeIssuesRead,
	"GET /api/v4/workspaces/{workspace}/projects/{project}/milestones":             tenancy.ScopeIssuesRead,
	"GET /api/v4/workspaces/{workspace}/projects/{project}/milestones/{milestone}": tenancy.ScopeIssuesRead,
	"GET /api/v4/workspaces/{workspace}/projects/{project}/assignable-users":       tenancy.ScopeIssuesRead,
	"GET /api/v4/workspaces/{workspace}/issue-types":                               tenancy.ScopeIssuesRead,
	"GET /api/v4/workspaces/{workspace}/people":                                    tenancy.ScopeIssuesRead,
	"GET /api/v4/workspaces/{workspace}/labels":                                    tenancy.ScopeIssuesRead,
	"GET /api/v4/workspaces/{workspace}/search":                                    tenancy.ScopeIssuesRead,
	"POST /api/v4/workspaces/{workspace}/issues/query":                             tenancy.ScopeIssuesRead,
	"GET /api/v4/workspaces/{workspace}/issues":                                    tenancy.ScopeIssuesRead,
	"GET /api/v4/workspaces/{workspace}/issues/by-key/{issueKey}":                  tenancy.ScopeIssuesRead,
	"GET /api/v4/workspaces/{workspace}/issues/{issue}":                            tenancy.ScopeIssuesRead,
	"GET /api/v4/workspaces/{workspace}/issues/{issue}/children":                   tenancy.ScopeIssuesRead,
	"GET /api/v4/workspaces/{workspace}/issues/{issue}/relations":                  tenancy.ScopeIssuesRead,
	"GET /api/v4/workspaces/{workspace}/issues/{issue}/referenced-by":              tenancy.ScopeIssuesRead,
	"GET /api/v4/workspaces/{workspace}/issues/{issue}/transitions":                tenancy.ScopeIssuesRead,
	"GET /api/v4/workspaces/{workspace}/issues/{issue}/comments":                   tenancy.ScopeIssuesRead,
	"GET /api/v4/workspaces/{workspace}/issues/{issue}/activity":                   tenancy.ScopeIssuesRead,
	"GET /api/v4/workspaces/{workspace}/issues/{issue}/markdown":                   tenancy.ScopeIssuesRead,
	"POST /api/v4/workspaces/{workspace}/issues":                                   tenancy.ScopeIssuesWrite,
	"PATCH /api/v4/workspaces/{workspace}/issues/{issue}":                          tenancy.ScopeIssuesWrite,
	"POST /api/v4/workspaces/{workspace}/issues/{issue}/transition":                tenancy.ScopeIssuesWrite,
	"POST /api/v4/workspaces/{workspace}/issues/{issue}/comments":                  tenancy.ScopeIssuesWrite,
	"PATCH /api/v4/workspaces/{workspace}/issues/{issue}/comments/{comment}":       tenancy.ScopeIssuesWrite,
	"GET /api/v4/workspaces/{workspace}/agent-runs":                                tenancy.ScopeAgent,
	"GET /api/v4/workspaces/{workspace}/agent-runs/{agentRun}/pipeline":            tenancy.ScopeAgent,
	"POST /api/v4/workspaces/{workspace}/agent-runs/{agentRun}/claim":              tenancy.ScopeAgent,
	"POST /api/v4/workspaces/{workspace}/agent-runs/{agentRun}/heartbeat":          tenancy.ScopeAgent,
	"POST /api/v4/workspaces/{workspace}/agent-runs/{agentRun}/run-token":          tenancy.ScopeAgent,
	"POST /api/v4/workspaces/{workspace}/agent-runs/{agentRun}/ci":                 tenancy.ScopeAgent,
	"POST /api/v4/workspaces/{workspace}/agent-runs/{agentRun}/events":             tenancy.ScopeAgent,
	"POST /api/v4/workspaces/{workspace}/agent-runs/{agentRun}/usage":              tenancy.ScopeAgent,
	"POST /api/v4/workspaces/{workspace}/agent-runs/{agentRun}/approval-requests":  tenancy.ScopeAgent,
	"POST /api/v4/workspaces/{workspace}/agent-runs/{agentRun}/complete":           tenancy.ScopeAgent,
	// Any scope: the handler admits only a plugin install's own token (ADR 0053).
	"GET /api/v4/workspaces/{workspace}/plugins/self": "",
}

// tokenScope returns the scope an operation needs from an API token; false means tokens
// may not call it.
func tokenScope(method, pattern string) (string, bool) {
	scope, ok := tokenOperations[method+" "+pattern]
	return scope, ok
}

type tokenKey struct{}

// admitToken lets an API token principal reach an operation only when the table lists it,
// the path names the token's workspace (else 404) and the token holds the scope. A token with
// the settings scope also reaches the settings operations; for those of settingsConfirmed, the
// password confirmed to make the token counts as the recent confirmation (ADR 0201).
// Routes outside the generated API never see token principals, so they stay signed out.
func admitToken(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p, ok := r.Context().Value(tokenKey{}).(identity.Principal)
		if !ok {
			next.ServeHTTP(w, r)
			return
		}
		pattern := chi.RouteContext(r.Context()).RoutePattern()
		scope, listed := tokenScope(r.Method, pattern)
		op := contract().byRoute[r.Method+" "+pattern]
		settings := op != nil && op.settings && slices.Contains(p.Scopes, tenancy.ScopeSettings)
		if !listed && !settings || p.RunID != uuid.Nil { // run tokens are for the MCP endpoint only (ADR 0078)
			problem(w, r, http.StatusForbidden, "token_not_allowed", "API tokens cannot use this operation.")
			return
		}
		if workspace, err := uuid.Parse(chi.URLParam(r, "workspace")); err != nil || workspace != p.TokenWorkspace {
			problem(w, r, http.StatusNotFound, "not_found", "Not found.")
			return
		}
		if !settings && scope != "" && !slices.Contains(p.Scopes, scope) {
			problem(w, r, http.StatusForbidden, "insufficient_scope", "This token lacks the "+scope+" scope.")
			return
		}
		if settings && op.confirmed {
			p.RecentAuth = time.Now() // for this request only: p is a copy
		}
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), principalKey{}, p)))
	})
}

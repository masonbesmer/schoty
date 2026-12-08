package httpserver

import (
	"context"
	"net/http"
	"slices"

	"schoty/internal/identity"
	"schoty/internal/tenancy"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

// tokenOperations is the complete list of operations an API token may call, with the
// scope each needs (ADR 0044). Everything else — account, sessions, security, admin,
// organization management, export/import, the event stream, and token management — is
// refused. The agent scope covers the agent protocol (V4-3, ADR 0046); the mcp scope
// admits a token to /mcp (V4-4, ADR 0047), whose tools need these scopes as well.
var tokenOperations = map[string]string{
	"GET /api/v1/orgs/{org}":                                           tenancy.ScopeIssuesRead,
	"GET /api/v1/orgs/{org}/projects":                                  tenancy.ScopeIssuesRead,
	"GET /api/v1/orgs/{org}/projects/{project}":                        tenancy.ScopeIssuesRead,
	"GET /api/v1/orgs/{org}/projects/{project}/issue-types":            tenancy.ScopeIssuesRead,
	"GET /api/v1/orgs/{org}/projects/{project}/milestones":             tenancy.ScopeIssuesRead,
	"GET /api/v1/orgs/{org}/projects/{project}/milestones/{milestone}": tenancy.ScopeIssuesRead,
	"GET /api/v1/orgs/{org}/projects/{project}/assignable-users":       tenancy.ScopeIssuesRead,
	"GET /api/v1/orgs/{org}/issue-types":                               tenancy.ScopeIssuesRead,
	"GET /api/v1/orgs/{org}/labels":                                    tenancy.ScopeIssuesRead,
	"GET /api/v1/orgs/{org}/search":                                    tenancy.ScopeIssuesRead,
	"POST /api/v1/orgs/{org}/issues/query":                             tenancy.ScopeIssuesRead,
	"GET /api/v1/orgs/{org}/issues":                                    tenancy.ScopeIssuesRead,
	"GET /api/v1/orgs/{org}/issues/by-key/{issueKey}":                  tenancy.ScopeIssuesRead,
	"GET /api/v1/orgs/{org}/issues/{issue}":                            tenancy.ScopeIssuesRead,
	"GET /api/v1/orgs/{org}/issues/{issue}/children":                   tenancy.ScopeIssuesRead,
	"GET /api/v1/orgs/{org}/issues/{issue}/relations":                  tenancy.ScopeIssuesRead,
	"GET /api/v1/orgs/{org}/issues/{issue}/referenced-by":              tenancy.ScopeIssuesRead,
	"GET /api/v1/orgs/{org}/issues/{issue}/transitions":                tenancy.ScopeIssuesRead,
	"GET /api/v1/orgs/{org}/issues/{issue}/comments":                   tenancy.ScopeIssuesRead,
	"GET /api/v1/orgs/{org}/issues/{issue}/activity":                   tenancy.ScopeIssuesRead,
	"GET /api/v1/orgs/{org}/issues/{issue}/markdown":                   tenancy.ScopeIssuesRead,
	"POST /api/v1/orgs/{org}/issues":                                   tenancy.ScopeIssuesWrite,
	"PATCH /api/v1/orgs/{org}/issues/{issue}":                          tenancy.ScopeIssuesWrite,
	"POST /api/v1/orgs/{org}/issues/{issue}/transition":                tenancy.ScopeIssuesWrite,
	"POST /api/v1/orgs/{org}/issues/{issue}/comments":                  tenancy.ScopeIssuesWrite,
	"PATCH /api/v1/orgs/{org}/issues/{issue}/comments/{comment}":       tenancy.ScopeIssuesWrite,
	"GET /api/v1/orgs/{org}/agent-runs":                                tenancy.ScopeAgent,
	"GET /api/v1/orgs/{org}/agent-runs/{agentRun}/pipeline":            tenancy.ScopeAgent,
	"POST /api/v1/orgs/{org}/agent-runs/{agentRun}/claim":              tenancy.ScopeAgent,
	"POST /api/v1/orgs/{org}/agent-runs/{agentRun}/heartbeat":          tenancy.ScopeAgent,
	"POST /api/v1/orgs/{org}/agent-runs/{agentRun}/run-token":          tenancy.ScopeAgent,
	"POST /api/v1/orgs/{org}/agent-runs/{agentRun}/events":             tenancy.ScopeAgent,
	"POST /api/v1/orgs/{org}/agent-runs/{agentRun}/usage":              tenancy.ScopeAgent,
	"POST /api/v1/orgs/{org}/agent-runs/{agentRun}/approval-requests":  tenancy.ScopeAgent,
	"POST /api/v1/orgs/{org}/agent-runs/{agentRun}/complete":           tenancy.ScopeAgent,
	// Any scope: the handler admits only a plugin install's own token (ADR 0053).
	"GET /api/v1/orgs/{org}/plugins/self": "",
}

// tokenScope returns the scope an operation needs from an API token; false means tokens
// may not call it.
func tokenScope(method, pattern string) (string, bool) {
	scope, ok := tokenOperations[method+" "+pattern]
	return scope, ok
}

type tokenKey struct{}

// admitToken lets an API token principal reach an operation only when the table lists it,
// the path names the token's organization (else 404) and the token holds the scope.
// Routes outside the generated API never see token principals, so they stay signed out.
func admitToken(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p, ok := r.Context().Value(tokenKey{}).(identity.Principal)
		if !ok {
			next.ServeHTTP(w, r)
			return
		}
		scope, listed := tokenScope(r.Method, chi.RouteContext(r.Context()).RoutePattern())
		if !listed || p.RunID != uuid.Nil { // run tokens are for the MCP endpoint only (ADR 0078)
			problem(w, r, http.StatusForbidden, "token_not_allowed", "API tokens cannot use this operation.")
			return
		}
		if org, err := uuid.Parse(chi.URLParam(r, "org")); err != nil || org != p.TokenOrg {
			problem(w, r, http.StatusNotFound, "not_found", "Not found.")
			return
		}
		if scope != "" && !slices.Contains(p.Scopes, scope) {
			problem(w, r, http.StatusForbidden, "insufficient_scope", "This token lacks the "+scope+" scope.")
			return
		}
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), principalKey{}, p)))
	})
}

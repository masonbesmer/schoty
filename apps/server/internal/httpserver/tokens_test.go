package httpserver

import (
	"net/http"
	"slices"
	"strings"
	"testing"

	"schoty/internal/api"
	"schoty/internal/tenancy"

	"github.com/go-chi/chi/v5"
)

// The token table is deny-by-default: only listed operations of the generated API are
// reachable, each inside a workspace, and none of the refused areas appear (V4-1).
func TestTokenOperationsDenyByDefault(t *testing.T) {
	r := chi.NewRouter()
	api.HandlerWithOptions(nil, api.ChiServerOptions{BaseRouter: r, BaseURL: "/api/v2"})
	routes := map[string]bool{}
	if err := chi.Walk(r, func(method, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		routes[method+" "+route] = true
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	for op, scope := range tokenOperations {
		if !routes[op] {
			t.Errorf("%s is not an API operation", op)
		}
		if !strings.Contains(op, " /api/v2/workspaces/{workspace}") {
			t.Errorf("%s is not inside a workspace", op)
		}
		if scope != tenancy.ScopeIssuesRead && scope != tenancy.ScopeIssuesWrite && scope != tenancy.ScopeAgent &&
			(scope != "" || op != "GET /api/v2/workspaces/{workspace}/plugins/self") {
			t.Errorf("%s needs unknown scope %q", op, scope)
		}
	}
	refused := []string{"/me", "/admin", "/auth", "/invites", "/setup", "/workspaces/{workspace}/me/", "/workspaces/{workspace}/service-identities", "/workspaces/{workspace}/members",
		"/workspaces/{workspace}/invites", "/workspaces/{workspace}/teams", "/workspaces/{workspace}/export", "/workspaces/{workspace}/usage", "/workspaces/import", "/workspaces/{workspace}/git", "/grants", "/automations",
		"/approvals", "/agent-profiles", "/pipelines", "/cancel", "/requeue", "/plugins/review", "/plugin-links"}
	allowed := 0
	for op := range routes {
		_, ok := tokenScope(strings.SplitN(op, " ", 2)[0], strings.SplitN(op, " ", 2)[1])
		if !ok {
			continue
		}
		allowed++
		path := strings.TrimPrefix(strings.SplitN(op, " ", 2)[1], "/api/v2")
		if path == "/events" || slices.ContainsFunc(refused, func(p string) bool { return strings.HasPrefix(path, p) || strings.Contains(path, p) }) {
			t.Errorf("%s is in a refused area", op)
		}
	}
	if allowed != len(tokenOperations) || allowed >= len(routes)/4 {
		t.Fatalf("allowed %d of %d operations", allowed, len(routes))
	}
	for _, op := range [][2]string{{"GET", "/api/v2/me"}, {"GET", "/api/v2/events"}, {"DELETE", "/api/v2/workspaces/{workspace}/issues/{issue}"},
		{"POST", "/api/v2/workspaces/{workspace}/me/api-tokens"}, {"GET", "/api/v2/workspaces"}, {"GET", "/api/v2/unknown"},
		{"POST", "/api/v2/workspaces/{workspace}/approvals/{approval}/approve"}, {"GET", "/api/v2/workspaces/{workspace}/agent-runs/{agentRun}/events"},
		{"POST", "/api/v2/workspaces/{workspace}/issues/{issue}/agent-runs"}, {"POST", "/api/v2/workspaces/{workspace}/agent-runs/{agentRun}/cancel"},
		{"GET", "/api/v2/workspaces/{workspace}/plugins"}, {"POST", "/api/v2/workspaces/{workspace}/plugins"}, {"POST", "/api/v2/workspaces/{workspace}/plugins/review"},
		{"PATCH", "/api/v2/workspaces/{workspace}/plugins/{install}"}, {"DELETE", "/api/v2/workspaces/{workspace}/plugins/{install}"}} {
		if _, ok := tokenScope(op[0], op[1]); ok {
			t.Errorf("%s %s must be refused", op[0], op[1])
		}
	}
}

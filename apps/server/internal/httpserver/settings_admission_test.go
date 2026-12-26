package httpserver

import (
	"context"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"

	"schoty/internal/identity"
	"schoty/internal/tenancy"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

// admitToken over every operation of the contract: a settings token reaches the settings operations and nothing else,
// and only the confirmed ones count as recently confirmed; a token without the scope gets neither (ADR 0201).
func TestAdmitTokenSettings(t *testing.T) {
	workspace := uuid.New()
	param := regexp.MustCompile(`\{\w+\}`)
	serve := func(op *apiOperation, p identity.Principal) (int, identity.Principal) {
		var got identity.Principal
		r := chi.NewRouter()
		r.With(admitToken).Method(op.method, "/api/v4"+op.path, http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
			got, _ = principalFrom(r.Context())
		}))
		path := param.ReplaceAllString(strings.ReplaceAll("/api/v4"+op.path, "{workspace}", workspace.String()), "x")
		req := httptest.NewRequest(op.method, path, nil)
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req.WithContext(context.WithValue(req.Context(), tokenKey{}, p)))
		return w.Code, got
	}
	for id, op := range contract().byID {
		settings := identity.Principal{UserID: uuid.New(), TokenID: uuid.New(), TokenWorkspace: workspace, Scopes: []string{tenancy.ScopeMCP, tenancy.ScopeSettings}}
		// An install's own endpoint takes any scope here and checks for the install's token itself (ADR 0053).
		code, got := serve(op, settings)
		if (code == 200) != (op.settings || id == "getPluginSelf") {
			t.Errorf("%s with the scope: %d", id, code)
		}
		if got.RecentAuth.IsZero() == op.confirmed {
			t.Errorf("%s: recently confirmed %v, want %v", id, !got.RecentAuth.IsZero(), op.confirmed)
		}
		others := settings
		others.Scopes = []string{tenancy.ScopeIssuesRead, tenancy.ScopeIssuesWrite, tenancy.ScopeAgent, tenancy.ScopeMCP}
		code, got = serve(op, others)
		if _, listed := tokenOperations[op.route()]; (code == 200) != listed || !got.RecentAuth.IsZero() {
			t.Errorf("%s without the scope: %d, confirmed at %v", id, code, got.RecentAuth)
		}
		if !op.settings {
			continue
		}
		elsewhere, run := settings, settings
		elsewhere.TokenWorkspace, run.RunID = uuid.New(), uuid.New()
		if code, _ := serve(op, elsewhere); code != 404 {
			t.Errorf("%s in another workspace: %d", id, code)
		}
		if code, _ := serve(op, run); code != 403 {
			t.Errorf("%s with a run token: %d", id, code)
		}
	}
}

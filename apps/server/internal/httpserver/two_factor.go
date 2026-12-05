package httpserver

import (
	"net/http"
	"strings"

	"schoty/internal/identity"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

const twoFactorRequiredTitle = "This organization requires two-factor authentication. Set up an authenticator app or a passkey in your account security settings; " +
	"if you have one, sign out and sign in again with your passkey, or with your password and authenticator code."

// orgRoutePrefix marks the organization-scoped routes of the generated API.
const orgRoutePrefix = "/api/v1/orgs/{org}"

// openWhileRefused are the organization routes a person refused by the two-factor policy
// may still call: read the organization, list and revoke their API tokens, remove their
// push and Live Activity tokens. Leaving (DELETE of their own membership) is checked apart.
var openWhileRefused = map[string]bool{
	"GET " + orgRoutePrefix:                                             true,
	"GET " + orgRoutePrefix + "/me/api-tokens":                          true,
	"DELETE " + orgRoutePrefix + "/me/api-tokens/{token}":               true,
	"DELETE " + orgRoutePrefix + "/me/push-devices":                     true,
	"DELETE " + orgRoutePrefix + "/agent-runs/{agentRun}/live-activity": true,
}

// enforceTwoFactor is the one place the organization two-factor policy (ADR 0057) refuses
// people on organization routes: sessions and native tokens whose sign-in did not use a
// second factor (ADR 0066), and people without one, sessions, native and personal API tokens alike
// (admitToken has already put a token's principal in the context). Reading the
// organization stays open so clients can show why, and so do the few routes that only
// remove the person's own access (openWhileRefused, leaving). Service identities and plugin
// installs are compliant by kind. Non-members and unknown organizations pass through to
// the route's own 404.
func (h *handlers) enforceTwoFactor(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		pattern := chi.RouteContext(r.Context()).RoutePattern()
		p, ok := principalFrom(r.Context())
		leaving := r.Method == http.MethodDelete && pattern == orgRoutePrefix+"/members/{user}" && chi.URLParam(r, "user") == p.UserID.String()
		if !ok || p.MFAPending || !strings.HasPrefix(pattern, orgRoutePrefix) || openWhileRefused[r.Method+" "+pattern] || leaving {
			next.ServeHTTP(w, r)
			return
		}
		org, err := uuid.Parse(chi.URLParam(r, "org"))
		if err != nil {
			next.ServeHTTP(w, r)
			return
		}
		if !h.twoFactorAllowed(w, r, p, org) {
			return
		}
		next.ServeHTTP(w, r)
	})
}

// twoFactorAllowed writes 403 two_factor_required (or 500) and returns false when the policy
// refuses p in org.
func (h *handlers) twoFactorAllowed(w http.ResponseWriter, r *http.Request, p identity.Principal, org uuid.UUID) bool {
	blocked, err := h.tenancy.TwoFactorBlocked(r.Context(), p.UserID, org, p.TwoFactorSession())
	if err != nil {
		h.Log.Error("two-factor policy check", "err", err, "request_id", RequestID(r.Context()))
		problem(w, r, http.StatusInternalServerError, "internal", "Internal error.")
		return false
	}
	if blocked {
		problem(w, r, http.StatusForbidden, "two_factor_required", twoFactorRequiredTitle)
		return false
	}
	return true
}

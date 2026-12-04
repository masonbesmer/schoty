package httpserver

import (
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

const twoFactorRequiredTitle = "This organization requires two-factor authentication. Set up an authenticator app or a passkey in your account security settings."

// orgRoutePrefix marks the organization-scoped routes of the generated API.
const orgRoutePrefix = "/api/v1/orgs/{org}"

// enforceTwoFactor is the one place the organization two-factor policy (ADR 0057) refuses
// people on organization routes: sessions, native tokens and personal API tokens alike
// (admitToken has already put a token's principal in the context). Reading the
// organization itself stays open so clients can show why. Service identities and plugin
// installs are compliant by kind. Non-members and unknown organizations pass through to
// the route's own 404.
func (h *handlers) enforceTwoFactor(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		pattern := chi.RouteContext(r.Context()).RoutePattern()
		p, ok := principalFrom(r.Context())
		if !ok || p.MFAPending || !strings.HasPrefix(pattern, orgRoutePrefix) || r.Method == http.MethodGet && pattern == orgRoutePrefix {
			next.ServeHTTP(w, r)
			return
		}
		org, err := uuid.Parse(chi.URLParam(r, "org"))
		if err != nil {
			next.ServeHTTP(w, r)
			return
		}
		if !h.twoFactorAllowed(w, r, p.UserID, org) {
			return
		}
		next.ServeHTTP(w, r)
	})
}

// twoFactorAllowed writes 403 two_factor_required (or 500) and returns false when the policy
// refuses user in org.
func (h *handlers) twoFactorAllowed(w http.ResponseWriter, r *http.Request, user, org uuid.UUID) bool {
	blocked, err := h.tenancy.TwoFactorBlocked(r.Context(), user, org)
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

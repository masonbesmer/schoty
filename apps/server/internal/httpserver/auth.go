package httpserver

import (
	"context"
	"errors"
	"log/slog"
	"math"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"time"

	"schoty/internal/api"
	"schoty/internal/identity"
	"schoty/internal/tenancy"

	"github.com/google/uuid"
	"github.com/oapi-codegen/nullable"
)

type metaKey struct{}
type principalKey struct{}
type oidcBindingKey struct{}

// Security holds the request-boundary policy derived from configuration.
type Security struct {
	BaseURL        *url.URL
	TrustedProxies []netip.Prefix
}

func (s Security) cookieName() string {
	if s.BaseURL != nil && s.BaseURL.Scheme == "https" {
		return "__Host-schoty_session" // Secure, host-only, Path=/ enforced by browsers
	}
	return "schoty_session"
}

func (s Security) oidcCookieName() string {
	if s.BaseURL != nil && s.BaseURL.Scheme == "https" {
		return "__Host-schoty_oidc"
	}
	return "schoty_oidc"
}

// oidcBindingCookie ties an OIDC flow to this browser. SameSite=Lax still sends it on the
// provider's top-level redirect back to the callback.
func (s Security) oidcBindingCookie(value string, maxAge time.Duration) string {
	return (&http.Cookie{Name: s.oidcCookieName(), Value: value, Path: "/", HttpOnly: true, SameSite: http.SameSiteLaxMode,
		Secure: s.BaseURL != nil && s.BaseURL.Scheme == "https", MaxAge: int(maxAge.Seconds())}).String()
}

func (s Security) origin() string {
	if s.BaseURL == nil {
		return ""
	}
	return s.BaseURL.Scheme + "://" + s.BaseURL.Host
}

func (s Security) sessionCookie(value string, expires time.Time) string {
	c := &http.Cookie{Name: s.cookieName(), Value: value, Path: "/", HttpOnly: true, SameSite: http.SameSiteLaxMode,
		Secure: s.BaseURL != nil && s.BaseURL.Scheme == "https"}
	if value == "" {
		c.MaxAge = -1
	} else {
		c.Expires = expires
	}
	return c.String()
}

// clientIP uses X-Forwarded-For only when the direct peer is a configured trusted proxy,
// taking the right-most address that is not itself a trusted proxy.
func (s Security) clientIP(r *http.Request) netip.Addr {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	peer, err := netip.ParseAddr(host)
	if err != nil {
		return netip.Addr{}
	}
	peer = peer.Unmap()
	if !s.trusted(peer) {
		return peer
	}
	// Some proxies append a separate header line instead of extending the first one.
	hops := strings.Split(strings.Join(r.Header.Values("X-Forwarded-For"), ","), ",")
	for i := len(hops) - 1; i >= 0; i-- {
		ip, err := netip.ParseAddr(strings.TrimSpace(hops[i]))
		if err != nil {
			return peer
		}
		if ip = ip.Unmap(); !s.trusted(ip) {
			return ip
		}
	}
	return peer
}

func (s Security) trusted(ip netip.Addr) bool {
	for _, p := range s.TrustedProxies {
		if p.Contains(ip) {
			return true
		}
	}
	return false
}

func metaFrom(ctx context.Context) identity.Meta {
	m, _ := ctx.Value(metaKey{}).(identity.Meta)
	return m
}

func principalFrom(ctx context.Context) (identity.Principal, bool) {
	p, ok := ctx.Value(principalKey{}).(identity.Principal)
	return p, ok
}

// csrfExempt lists unsafe endpoints that are not called by browsers with ambient
// credentials (PKCE token exchange; signature-verified webhooks).
var csrfExempt = map[string]bool{}

// isGitWebhook matches the signature-authenticated webhook endpoints (Git connections and
// automation rules), which ignore cookies.
func isGitWebhook(r *http.Request) bool {
	parts := strings.Split(r.URL.Path, "/")
	// /api/v4/workspaces/..., or the /api/v2/workspaces/... and /api/v1/orgs/... webhook URLs kept for senders
	// (ADR 0083, ADR 0182).
	if r.Method != http.MethodPost || len(parts) < 7 || parts[1] != "api" ||
		!((parts[2] == "v4" || parts[2] == "v2") && parts[3] == "workspaces" || parts[2] == "v1" && parts[3] == "orgs") {
		return false
	}
	// .../git/connections/{connection}/webhook, or .../automations/{rule}/webhook (automation inbound webhook).
	return len(parts) == 9 && parts[5] == "git" && parts[6] == "connections" && parts[8] == "webhook" ||
		len(parts) == 8 && parts[5] == "automations" && parts[7] == "webhook"
}

// probeRoutes answer without a caller, so a failed credential lookup does not refuse them.
var probeRoutes = map[string]bool{"/api/v4/health": true, "/api/v4/ready": true}

// headerKey holds the response headers, so a strict handler can add one (Retry-After).
type headerKey struct{}

// retryAfterMinute marks a rate-limited answer: identity limits count per minute (A01-6).
func retryAfterMinute(ctx context.Context) { retryAfter(ctx, time.Minute) }

// retryAfter sets Retry-After on the answer to ctx's request, rounded up to whole seconds.
func retryAfter(ctx context.Context, wait time.Duration) {
	if h, ok := ctx.Value(headerKey{}).(http.Header); ok {
		h.Set("Retry-After", strconv.Itoa(int(math.Ceil(wait.Seconds()))))
	}
}

// originRefusal names the cause when the browser is on this server under another address
// than SCHOTY_BASE_URL (an IP, a second host name, http for https): the request's Origin
// is its own Host. A real cross-site request gets the plain refusal (A01-9).
func originRefusal(r *http.Request, origin string) string {
	o, err := url.Parse(r.Header.Get("Origin"))
	if err != nil || origin == "" || o.Host == "" || !strings.EqualFold(o.Host, r.Host) {
		return "Cross-site request refused."
	}
	return "Schoty accepts changes only at its configured address, " + origin + " (SCHOTY_BASE_URL). Open it there and try again."
}

// authenticate attaches request metadata and, for API calls, the session principal.
// Unsafe requests that are not bearer-authenticated must carry this instance's Origin:
// this blocks cross-site form/fetch CSRF (including login CSRF) in every browser that
// sends Origin, which all supported browsers do for non-GET requests.
func authenticate(log *slog.Logger, sec Security, ids *identity.Service) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			ctx := context.WithValue(r.Context(), metaKey{}, identity.Meta{
				IP: sec.clientIP(r), RequestID: RequestID(r.Context()), UserAgent: r.UserAgent(),
			})
			ctx = context.WithValue(ctx, headerKey{}, w.Header())
			if !strings.HasPrefix(r.URL.Path, "/api/") {
				next.ServeHTTP(w, r.WithContext(ctx))
				return
			}
			// Session-scoped API responses must never survive a revocation or an account switch.
			w.Header().Set("Cache-Control", "no-store")
			if isPublicBoard(r) { // anonymous by design: no cookie or credential is read (V6-1)
				next.ServeHTTP(w, r.WithContext(ctx))
				return
			}
			if c, err := r.Cookie(sec.oidcCookieName()); err == nil {
				ctx = context.WithValue(ctx, oidcBindingKey{}, c.Value)
			}
			token, bearer := bearerToken(r)
			unsafe := r.Method != http.MethodGet && r.Method != http.MethodHead && r.Method != http.MethodOptions
			if unsafe && !bearer && !csrfExempt[r.URL.Path] && !isGitWebhook(r) && r.Header.Get("Origin") != sec.origin() {
				problem(w, r.WithContext(ctx), http.StatusForbidden, "csrf_origin_mismatch", originRefusal(r, sec.origin()))
				return
			}
			var err error
			if bearer && ids != nil && strings.HasPrefix(token, tenancy.TokenPrefix) {
				// API tokens are admitted per operation by admitToken (ADR 0044).
				var p identity.Principal
				if p, err = ids.AuthenticateAPIToken(ctx, token); err == nil {
					ctx = context.WithValue(ctx, tokenKey{}, p)
				}
			} else if bearer && ids != nil {
				var p identity.Principal
				if p, err = ids.AuthenticateBearer(ctx, token); err == nil {
					ctx = context.WithValue(ctx, principalKey{}, p)
				}
			} else if c, cerr := r.Cookie(sec.cookieName()); cerr == nil && ids != nil {
				var p identity.Principal
				if p, err = ids.Authenticate(ctx, c.Value); err == nil {
					ctx = context.WithValue(ctx, principalKey{}, p)
				}
			}
			// Only an unknown, revoked or expired credential leaves the request anonymous (and so
			// 401). A lookup that failed, such as while the database is unreachable, says nothing
			// about the credential: answer 503 rather than tell the client to sign in again.
			// Liveness and readiness do not need the caller and still answer.
			if err != nil && !errors.Is(err, identity.ErrUnauthenticated) && !probeRoutes[r.URL.Path] {
				serverError(log, w, r.WithContext(ctx), "credential lookup", err)
				return
			}
			next.ServeHTTP(w, r.WithContext(ctx))
		})
	}
}

// --- handlers ---

func (h *handlers) prob(ctx context.Context, status int, code, title string, fields ...api.FieldError) api.Problem {
	p := api.Problem{Type: "about:blank", Title: title, Status: int32(status), Code: code, RequestId: RequestID(ctx)}
	if len(fields) > 0 {
		p.FieldErrors = &fields
	}
	return p
}

// identityProblem maps service errors to safe, stable problem responses.
func (h *handlers) identityProblem(ctx context.Context, err error) (int, api.Problem) {
	field := func(f, code, msg string) api.FieldError { return api.FieldError{Field: f, Code: code, Message: &msg} }
	switch {
	case errors.Is(err, identity.ErrInvalidEmail):
		return 422, h.prob(ctx, 422, "validation_failed", "Invalid input.", field("email", "invalid", "Enter a valid email address."))
	case errors.Is(err, identity.ErrBlankPassword):
		return 422, h.prob(ctx, 422, "validation_failed", "Invalid input.", field("password", "blank", "A password cannot be only spaces or invisible characters."))
	case errors.Is(err, identity.ErrWeakPassword):
		return 422, h.prob(ctx, 422, "validation_failed", "Invalid input.", field("password", "length", "Use 12 to 256 characters."))
	case errors.Is(err, identity.ErrInvalidName):
		return 422, h.prob(ctx, 422, "validation_failed", "Invalid input.", field("displayName", "length", "Use 1 to 200 characters on one line, without hidden formatting characters."))
	case errors.Is(err, identity.ErrBadSetupToken):
		return 403, h.prob(ctx, 403, "invalid_setup_token", "The setup token is invalid or expired.")
	case errors.Is(err, identity.ErrSetupDone):
		return 409, h.prob(ctx, 409, "setup_completed", "This instance is already set up.")
	case errors.Is(err, identity.ErrInvalidLogin):
		return 401, h.prob(ctx, 401, "invalid_credentials", "Incorrect email or password.")
	case errors.Is(err, identity.ErrRateLimited):
		retryAfterMinute(ctx)
		return 429, h.prob(ctx, 429, "rate_limited", "Too many attempts. Try again in a minute.")
	case errors.Is(err, identity.ErrForbidden):
		return 403, h.prob(ctx, 403, "forbidden", "You don't have permission to do that.")
	case errors.Is(err, identity.ErrRecentAuthRequired):
		return 403, h.prob(ctx, 403, "recent_auth_required", "Confirm your password again to continue.")
	case errors.Is(err, identity.ErrSecondFactorRequired):
		return 403, h.prob(ctx, 403, "second_factor_required", "Sign out and sign in again with your passkey, or with your password and authenticator code, to change your sign-in methods.")
	case errors.Is(err, identity.ErrAccountDisabled):
		return 403, h.prob(ctx, 403, "account_disabled", "Your account is disabled, so your password was not changed. Ask an administrator to enable it, then use this recovery token again.")
	case errors.Is(err, identity.ErrInvalidToken):
		return 400, h.prob(ctx, 400, "invalid_token", "This link is invalid, already used, or expired.")
	case errors.Is(err, identity.ErrInviteExists):
		return 409, h.prob(ctx, 409, "invite_exists", "An open invitation already exists for this email.")
	case errors.Is(err, identity.ErrEmailTaken):
		return 409, h.prob(ctx, 409, "email_taken", "An account with this email already exists.")
	case errors.Is(err, identity.ErrNotFound):
		return 404, h.prob(ctx, 404, "not_found", "Not found.")
	case errors.Is(err, identity.ErrPasswordRequired):
		return 422, h.prob(ctx, 422, "password_required", "Set a password first, so you can still sign in.")
	case errors.Is(err, identity.ErrLastAdmin):
		return 422, h.prob(ctx, 422, "last_admin", "Keep at least one active instance administrator.")
	case errors.Is(err, identity.ErrSelfManagement):
		return 422, h.prob(ctx, 422, "self_management", "You can't disable yourself or remove your own administrator rights.")
	case errors.Is(err, identity.ErrSoleOwner):
		title := "This person is the only active owner of a workspace. Make another member an owner there first."
		var sole *identity.SoleOwnerError
		if errors.As(err, &sole) && len(sole.Workspaces) > 0 {
			title = "This person is the only active owner of " + strings.Join(sole.Workspaces, ", ") + ". Make another member an owner there first."
		}
		return 409, h.prob(ctx, 409, "last_owner", title)
	case errors.Is(err, identity.ErrInvalidStatus):
		return 422, h.prob(ctx, 422, "validation_failed", "Status must be active or disabled.")
	default:
		return 0, api.Problem{}
	}
}

// signedIn returns the principal, refusing MFA-pending sessions.
func (h *handlers) signedIn(ctx context.Context) (identity.Principal, *api.Problem, int) {
	p, ok := principalFrom(ctx)
	if !ok {
		pr := h.prob(ctx, 401, "unauthenticated", "Sign in required.")
		return p, &pr, 401
	}
	if p.MFAPending {
		pr := h.prob(ctx, 401, "mfa_required", "Second factor required.")
		return p, &pr, 401
	}
	return p, nil, 0
}

func (h *handlers) GetInstance(ctx context.Context, _ api.GetInstanceRequestObject) (api.GetInstanceResponseObject, error) {
	required, err := h.Identity.SetupRequired(ctx)
	if err != nil {
		return nil, err
	}
	id, err := h.Identity.InstanceID(ctx)
	if err != nil {
		return nil, err
	}
	out := api.GetInstance200JSONResponse{InstanceId: id, SetupRequired: required, Version: h.Version, PasskeysAvailable: h.Identity.PasskeysAvailable(), PushEnabled: new(h.Push != nil), PublicBoardsEnabled: new(h.PublicBoards), SeedUiEnabled: new(h.SeedUI)}
	if h.Identity.OIDCEnabled() && h.OIDCName != "" {
		out.OidcProvider = &h.OIDCName
	}
	if limit := h.tenancy.AttachmentMaxBytes(); limit > 0 {
		out.AttachmentMaxBytes = &limit
	}
	return out, nil
}

func (h *handlers) CompleteSetup(ctx context.Context, req api.CompleteSetupRequestObject) (api.CompleteSetupResponseObject, error) {
	b := req.Body
	res, err := h.Identity.Setup(ctx, metaFrom(ctx), b.SetupToken, b.Email, b.DisplayName, b.Password)
	if code, p := h.identityProblem(ctx, err); code != 0 {
		return api.CompleteSetupdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: p}, nil
	} else if err != nil {
		return nil, err
	}
	cookie := h.Sec.sessionCookie(res.Secret, res.ExpiresAt)
	return api.CompleteSetup201JSONResponse{Body: me(res), Headers: api.CompleteSetup201ResponseHeaders{SetCookie: &cookie}}, nil
}

func me(res identity.SessionResult) api.Me {
	u := res.User
	return api.Me{Id: u.ID, Email: u.Email, DisplayName: u.DisplayName, IsInstanceAdmin: u.IsInstanceAdmin}
}

func (h *handlers) Login(ctx context.Context, req api.LoginRequestObject) (api.LoginResponseObject, error) {
	res, err := h.Identity.Login(ctx, metaFrom(ctx), req.Body.Email, req.Body.Password)
	if code, p := h.identityProblem(ctx, err); code != 0 {
		return api.LogindefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: p}, nil
	} else if err != nil {
		return nil, err
	}
	cookie := h.Sec.sessionCookie(res.Secret, res.ExpiresAt)
	out := api.LoginResult{MfaRequired: res.MFARequired}
	if !res.MFARequired {
		m := me(res)
		out.User = &m
	}
	return api.Login200JSONResponse{Body: out, Headers: api.Login200ResponseHeaders{SetCookie: &cookie}}, nil
}

func (h *handlers) Logout(ctx context.Context, _ api.LogoutRequestObject) (api.LogoutResponseObject, error) {
	clear := h.Sec.sessionCookie("", time.Time{})
	if p, ok := principalFrom(ctx); ok { // MFA-pending sessions may log out too
		if err := h.Identity.Logout(ctx, metaFrom(ctx), p); err != nil {
			return nil, err
		}
	}
	return api.Logout204Response{Headers: api.Logout204ResponseHeaders{SetCookie: &clear}}, nil
}

// nobodySignedIn: the request asked for 204 instead of 401 when it has no session, and has none.
func nobodySignedIn(ctx context.Context, optional *bool) bool {
	_, ok := principalFrom(ctx)
	return !ok && optional != nil && *optional
}

func (h *handlers) GetMe(ctx context.Context, req api.GetMeRequestObject) (api.GetMeResponseObject, error) {
	if nobodySignedIn(ctx, req.Params.Optional) {
		return api.GetMe204Response{}, nil
	}
	p, pr, code := h.signedIn(ctx)
	if pr != nil {
		return api.GetMedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: *pr}, nil
	}
	u, err := h.Identity.User(ctx, p.UserID)
	if err != nil {
		return nil, err
	}
	out := me(identity.SessionResult{User: u})
	has, err := h.Identity.HasPassword(ctx, u.ID)
	if err != nil {
		return nil, err
	}
	out.HasPassword = &has
	out.RecentAuthSeconds = new(h.Identity.RecentAuthSeconds(p))
	return api.GetMe200JSONResponse(out), nil
}

func (h *handlers) ListMySessions(ctx context.Context, _ api.ListMySessionsRequestObject) (api.ListMySessionsResponseObject, error) {
	p, pr, code := h.signedIn(ctx)
	if pr != nil {
		return api.ListMySessionsdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: *pr}, nil
	}
	rows, err := h.Identity.Sessions(ctx, p.UserID)
	if err != nil {
		return nil, err
	}
	items := make([]api.SessionInfo, len(rows))
	for i, r := range rows {
		items[i] = api.SessionInfo{Id: r.ID, Kind: api.SessionInfoKind(r.Kind), AuthMethod: r.AuthMethod, ClientLabel: r.ClientLabel,
			CreatedAt: r.CreatedAt, LastSeenAt: r.LastSeenAt, ExpiresAt: r.AbsoluteExpiresAt, Current: r.ID == p.SessionID}
	}
	return api.ListMySessions200JSONResponse{Items: items}, nil
}

func (h *handlers) RevokeMySession(ctx context.Context, req api.RevokeMySessionRequestObject) (api.RevokeMySessionResponseObject, error) {
	p, pr, code := h.signedIn(ctx)
	if pr != nil {
		return api.RevokeMySessiondefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: *pr}, nil
	}
	err := h.Identity.RevokeSession(ctx, metaFrom(ctx), p, uuid.UUID(req.Session))
	if code, pb := h.identityProblem(ctx, err); code != 0 {
		return api.RevokeMySessiondefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: pb}, nil
	} else if err != nil {
		return nil, err
	}
	return api.RevokeMySession204Response{}, nil
}

func (h *handlers) GetMyPreferences(ctx context.Context, req api.GetMyPreferencesRequestObject) (api.GetMyPreferencesResponseObject, error) {
	if nobodySignedIn(ctx, req.Params.Optional) {
		return api.GetMyPreferences204Response{}, nil
	}
	p, pr, code := h.signedIn(ctx)
	if pr != nil {
		return api.GetMyPreferencesdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: *pr}, nil
	}
	prefs, err := h.Identity.Preferences(ctx, p.UserID)
	if err != nil {
		return nil, err
	}
	return api.GetMyPreferences200JSONResponse(preferencesBody(prefs)), nil
}

// preferencesBody renders stored preferences; a nil time zone is sent as null (the device's zone).
func preferencesBody(p identity.Preferences) api.UserPreferences {
	zone := nullable.NewNullNullable[string]()
	if p.TimeZone != nil {
		zone.Set(*p.TimeZone)
	}
	return api.UserPreferences{Accent: api.Accent(p.Accent), TimeZone: zone}
}

func (h *handlers) ListMyNotices(ctx context.Context, _ api.ListMyNoticesRequestObject) (api.ListMyNoticesResponseObject, error) {
	p, pr, code := h.signedIn(ctx)
	if pr != nil {
		return api.ListMyNoticesdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: *pr}, nil
	}
	rows, err := h.Identity.UpgradeNotices(ctx, p.UserID)
	if err != nil {
		return nil, err
	}
	items := make([]api.UpgradeNotice, len(rows))
	for i, r := range rows {
		items[i] = api.UpgradeNotice{Id: r.ID, Key: r.Key, CreatedAt: r.CreatedAt}
	}
	return api.ListMyNotices200JSONResponse{Items: items}, nil
}

func (h *handlers) DismissMyNotice(ctx context.Context, req api.DismissMyNoticeRequestObject) (api.DismissMyNoticeResponseObject, error) {
	p, pr, code := h.signedIn(ctx)
	if pr != nil {
		return api.DismissMyNoticedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: *pr}, nil
	}
	found, err := h.Identity.DismissUpgradeNotice(ctx, p.UserID, uuid.UUID(req.Notice))
	if err != nil {
		return nil, err
	}
	if !found {
		return api.DismissMyNoticedefaultApplicationProblemPlusJSONResponse{StatusCode: 404, Body: h.prob(ctx, 404, "not_found", "Not found.")}, nil
	}
	return api.DismissMyNotice204Response{}, nil
}

func (h *handlers) UpdateMyPreferences(ctx context.Context, req api.UpdateMyPreferencesRequestObject) (api.UpdateMyPreferencesResponseObject, error) {
	p, pr, code := h.signedIn(ctx)
	if pr != nil {
		return api.UpdateMyPreferencesdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: *pr}, nil
	}
	invalid := func(field, msg string) (api.UpdateMyPreferencesResponseObject, error) {
		return api.UpdateMyPreferencesdefaultApplicationProblemPlusJSONResponse{StatusCode: 422,
			Body: h.prob(ctx, 422, "validation_failed", "Invalid input.", api.FieldError{Field: field, Code: "invalid", Message: &msg})}, nil
	}
	var change identity.PreferencesChange
	if req.Body.Accent != nil {
		if !req.Body.Accent.Valid() {
			return invalid("accent", "Choose one of the listed accents.")
		}
		change.Accent = new(string(*req.Body.Accent))
	}
	// Omitted keeps the zone; null clears it (the device's zone); a name must be a known IANA zone (ADR 0095).
	if req.Body.TimeZone.IsSpecified() {
		change.SetTimeZone = true
		if !req.Body.TimeZone.IsNull() {
			zone := req.Body.TimeZone.MustGet()
			if !identity.ValidTimeZone(zone) {
				return invalid("timeZone", "Choose an IANA time zone such as Europe/Berlin, or none to use this device's.")
			}
			change.TimeZone = &zone
		}
	}
	prefs, err := h.Identity.UpdatePreferences(ctx, p.UserID, change)
	if err != nil {
		return nil, err
	}
	return api.UpdateMyPreferences200JSONResponse(preferencesBody(prefs)), nil
}

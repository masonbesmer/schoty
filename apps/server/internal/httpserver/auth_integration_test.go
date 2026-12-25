//go:build integration

package httpserver_test

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"schoty/internal/db/dbtest"
	"schoty/internal/httpserver"
	"schoty/internal/identity"

	"github.com/descope/virtualwebauthn"
)

const origin = "https://schoty.test"

type client struct {
	t      *testing.T
	srv    *httptest.Server
	cookie string
	bearer string // an API token (ADR 0044)
}

func (c *client) do(method, path, body string, hdr map[string]string) (int, map[string]any, *http.Response) {
	c.t.Helper()
	req, _ := http.NewRequest(method, c.srv.URL+path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	if c.cookie != "" {
		req.Header.Set("Cookie", c.cookie)
	}
	if c.bearer != "" {
		req.Header.Set("Authorization", "Bearer "+c.bearer)
	}
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	resp, err := c.srv.Client().Do(req)
	if err != nil {
		c.t.Fatal(err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	var out map[string]any
	_ = json.Unmarshal(raw, &out)
	return resp.StatusCode, out, resp
}

var sameOrigin = map[string]string{"Origin": origin}

func TestBrowserAuthFlow(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ids := identity.New(d.App)
	base, _ := url.Parse(origin)
	srv := httptest.NewServer(httpserver.New(httpserver.Deps{Log: slog.New(slog.DiscardHandler), Pool: d.App, Version: "t",
		Identity: ids, Sec: httpserver.Security{BaseURL: base}}))
	defer srv.Close()
	c := &client{t: t, srv: srv}

	if code, body, _ := c.do("GET", "/api/v4/instance", "", nil); code != 200 || body["setupRequired"] != true {
		t.Fatalf("instance: %d %v", code, body)
	}
	tok, _ := ids.CreateSetupToken(context.Background())
	setup := `{"setupToken":"` + tok + `","email":"admin@example.com","displayName":"Admin","password":"correct horse battery staple"}`

	if code, body, _ := c.do("POST", "/api/v4/setup", setup, nil); code != 403 || body["code"] != "csrf_origin_mismatch" {
		t.Fatalf("setup without Origin: %d %v", code, body)
	}
	if code, body, _ := c.do("POST", "/api/v4/setup", setup, map[string]string{"Origin": "https://evil.test"}); code != 403 {
		t.Fatalf("setup cross-origin: %d %v", code, body)
	}
	if code, body, _ := c.do("POST", "/api/v4/setup", strings.Replace(setup, tok, "nope", 1), sameOrigin); code != 403 || body["code"] != "invalid_setup_token" {
		t.Fatalf("bad token: %d %v", code, body)
	}
	if code, body, _ := c.do("POST", "/api/v4/setup", strings.Replace(setup, "correct horse battery staple", "short", 1), sameOrigin); code != 422 {
		t.Fatalf("weak password: %d %v", code, body)
	}
	code, body, resp := c.do("POST", "/api/v4/setup", setup, sameOrigin)
	if code != 201 || body["isInstanceAdmin"] != true {
		t.Fatalf("setup: %d %v", code, body)
	}
	sc := resp.Header.Get("Set-Cookie")
	for _, want := range []string{"__Host-schoty_session=", "Path=/", "HttpOnly", "Secure", "SameSite=Lax"} {
		if !strings.Contains(sc, want) {
			t.Fatalf("cookie %q missing %q", sc, want)
		}
	}
	if strings.Contains(sc, "Domain=") {
		t.Fatal("__Host- cookie must not set Domain")
	}
	c.cookie = strings.SplitN(sc, ";", 2)[0]
	if code, _, _ := c.do("POST", "/api/v4/setup", setup, sameOrigin); code != 409 {
		t.Fatalf("second setup: %d", code)
	}

	if code, body, _ := c.do("GET", "/api/v4/me", "", nil); code != 200 || body["email"] != "admin@example.com" {
		t.Fatalf("me: %d %v", code, body)
	}
	if code, body, _ := c.do("GET", "/api/v4/me/sessions", "", nil); code != 200 {
		t.Fatalf("sessions: %d %v", code, body)
	} else if items := body["items"].([]any); len(items) != 1 || items[0].(map[string]any)["current"] != true {
		t.Fatalf("sessions body: %v", body)
	}

	// Login CSRF is refused; wrong password is a generic 401.
	anon := &client{t: t, srv: srv}
	login := `{"email":"admin@example.com","password":"correct horse battery staple"}`
	if code, _, _ := anon.do("POST", "/api/v4/auth/login", login, map[string]string{"Origin": "https://evil.test"}); code != 403 {
		t.Fatalf("login csrf: %d", code)
	}
	if code, body, _ := anon.do("POST", "/api/v4/auth/login", strings.Replace(login, "staple", "stapler", 1), sameOrigin); code != 401 || body["code"] != "invalid_credentials" {
		t.Fatalf("bad login: %d %v", code, body)
	}
	if code, body, resp := anon.do("POST", "/api/v4/auth/login", login, sameOrigin); code != 200 || body["mfaRequired"] != false {
		t.Fatalf("login: %d %v", code, body)
	} else {
		anon.cookie = strings.SplitN(resp.Header.Get("Set-Cookie"), ";", 2)[0]
	}

	// Logout clears the cookie and ends the session server-side.
	code, _, resp = c.do("POST", "/api/v4/auth/logout", "", sameOrigin)
	if code != 204 || !strings.Contains(resp.Header.Get("Set-Cookie"), "Max-Age=0") {
		t.Fatalf("logout: %d %q", code, resp.Header.Get("Set-Cookie"))
	}
	if code, body, _ := c.do("GET", "/api/v4/me", "", nil); code != 401 || body["code"] != "unauthenticated" {
		t.Fatalf("me after logout: %d %v", code, body)
	}
	if code, _, _ := anon.do("GET", "/api/v4/me", "", nil); code != 200 {
		t.Fatal("other session must be unaffected")
	}
}

// An MFA-pending session reaches only the second-factor endpoints and logout.
func TestMFAPendingSessionIsConfined(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ids := identity.New(d.App, identity.WithMasterKey(make([]byte, 32)))
	base, _ := url.Parse(origin)
	srv := httptest.NewServer(httpserver.New(httpserver.Deps{Log: slog.New(slog.DiscardHandler), Pool: d.App, Identity: ids, Sec: httpserver.Security{BaseURL: base}}))
	defer srv.Close()
	ctx := context.Background()
	tok, _ := ids.CreateSetupToken(ctx)
	admin, _ := ids.Setup(ctx, identity.Meta{}, tok, "admin@example.com", "Admin", "correct horse battery staple")
	p, _ := ids.Authenticate(ctx, admin.Secret)
	_, _ = ids.BeginTOTP(ctx, identity.Meta{}, p, "Schoty")
	_, _ = d.Owner.Exec(ctx, `UPDATE totp_factors SET confirmed_at = now()`)

	c := &client{t: t, srv: srv}
	code, body, resp := c.do("POST", "/api/v4/auth/login", `{"email":"admin@example.com","password":"correct horse battery staple"}`, sameOrigin)
	if code != 200 || body["mfaRequired"] != true || body["user"] != nil {
		t.Fatalf("login: %d %v", code, body)
	}
	c.cookie = strings.SplitN(resp.Header.Get("Set-Cookie"), ";", 2)[0]
	for _, path := range []string{"/api/v4/me", "/api/v4/me/sessions"} {
		if code, body, _ := c.do("GET", path, "", nil); code != 401 || body["code"] != "mfa_required" {
			t.Fatalf("%s with pending session: %d %v", path, code, body)
		}
	}
	if code, _, _ := c.do("POST", "/api/v4/admin/invites", `{"email":"x@example.com"}`, sameOrigin); code != 401 {
		t.Fatalf("admin action with pending session: %d", code)
	}
	if code, body, _ := c.do("POST", "/api/v4/auth/totp/verify", `{"code":"000000"}`, sameOrigin); code != 400 || body["code"] != "invalid_code" {
		t.Fatalf("verify wrong code: %d %v", code, body)
	}
}

func TestPasskeyOverHTTP(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	base, _ := url.Parse(origin)
	ids := identity.New(d.App, identity.WithWebAuthn(base))
	srv := httptest.NewServer(httpserver.New(httpserver.Deps{Log: slog.New(slog.DiscardHandler), Pool: d.App, Identity: ids, Sec: httpserver.Security{BaseURL: base}}))
	defer srv.Close()
	ctx := context.Background()
	tok, _ := ids.CreateSetupToken(ctx)
	admin, _ := ids.Setup(ctx, identity.Meta{}, tok, "admin@example.com", "Admin", "correct horse battery staple")
	c := &client{t: t, srv: srv, cookie: "__Host-schoty_session=" + admin.Secret}
	rp := virtualwebauthn.RelyingParty{ID: "schoty.test", Name: "Schoty", Origin: origin}
	dev := virtualwebauthn.NewAuthenticatorWithOptions(virtualwebauthn.AuthenticatorOptions{UserHandle: admin.User.WebauthnHandle})
	cred := virtualwebauthn.NewCredential(virtualwebauthn.KeyTypeEC2)

	code, body, _ := c.do("POST", "/api/v4/me/passkeys/options", "", sameOrigin)
	if code != 200 {
		t.Fatalf("options: %d %v", code, body)
	}
	optsJSON, _ := json.Marshal(body["options"])
	att, err := virtualwebauthn.ParseAttestationOptions(string(optsJSON))
	if err != nil {
		t.Fatal(err)
	}
	reg := `{"ceremony":"` + body["ceremony"].(string) + `","name":"Laptop","credential":` + virtualwebauthn.CreateAttestationResponse(rp, dev, cred, *att) + `}`
	if code, body, _ := c.do("POST", "/api/v4/me/passkeys", reg, sameOrigin); code != 201 {
		t.Fatalf("register: %d %v", code, body)
	}
	dev.AddCredential(cred)

	anon := &client{t: t, srv: srv}
	code, body, _ = anon.do("POST", "/api/v4/auth/passkey/options", "", sameOrigin)
	if code != 200 {
		t.Fatalf("login options: %d %v", code, body)
	}
	optsJSON, _ = json.Marshal(body["options"])
	ass, err := virtualwebauthn.ParseAssertionOptions(string(optsJSON))
	if err != nil {
		t.Fatal(err)
	}
	login := `{"ceremony":"` + body["ceremony"].(string) + `","credential":` + virtualwebauthn.CreateAssertionResponse(rp, dev, cred, *ass) + `}`
	code, body, resp := anon.do("POST", "/api/v4/auth/passkey", login, sameOrigin)
	if code != 200 || body["email"] != "admin@example.com" || !strings.Contains(resp.Header.Get("Set-Cookie"), "__Host-schoty_session=") {
		t.Fatalf("passkey login: %d %v", code, body)
	}
	if code, body, _ := anon.do("POST", "/api/v4/auth/passkey", login, sameOrigin); code != 400 || body["code"] != "ceremony_expired" {
		t.Fatalf("replayed assertion: %d %v", code, body)
	}
	if code, body, _ := c.do("GET", "/api/v4/me/passkeys", "", nil); code != 200 || len(body["items"].([]any)) != 1 {
		t.Fatalf("list: %d %v", code, body)
	}
}

func TestNativeCodeFlow(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	base, _ := url.Parse(origin)
	ids := identity.New(d.App)
	srv := httptest.NewServer(httpserver.New(httpserver.Deps{Log: slog.New(slog.DiscardHandler), Pool: d.App, Identity: ids, Sec: httpserver.Security{BaseURL: base}}))
	defer srv.Close()
	srv.Client().CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	ctx := context.Background()
	tok, _ := ids.CreateSetupToken(ctx)
	admin, _ := ids.Setup(ctx, identity.Meta{}, tok, "admin@example.com", "Admin", "correct horse battery staple")
	browser := &client{t: t, srv: srv, cookie: "__Host-schoty_session=" + admin.Secret}

	verifier := strings.Repeat("v", 64)
	sum := sha256.Sum256([]byte(verifier))
	q := url.Values{"client_id": {"schoty-ios"}, "redirect_uri": {"schoty://auth/callback"}, "code_challenge": {base64.RawURLEncoding.EncodeToString(sum[:])},
		"code_challenge_method": {"S256"}, "state": {"state-0123456789abcdef"}}
	authorize := "/api/v4/auth/authorize?" + q.Encode()

	bad := url.Values{}
	for k, v := range q {
		bad[k] = v
	}
	bad.Set("redirect_uri", "https://evil.test/cb")
	if code, _, resp := browser.do("GET", "/api/v4/auth/authorize?"+bad.Encode(), "", nil); code != 400 || resp.Header.Get("Location") != "" {
		t.Fatalf("unregistered redirect: %d %q", code, resp.Header.Get("Location"))
	}
	anon := &client{t: t, srv: srv}
	if code, _, resp := anon.do("GET", authorize, "", nil); code != 302 || !strings.HasPrefix(resp.Header.Get("Location"), "/login?next=%2Fauthorize%3F") {
		t.Fatalf("anonymous authorize: %d %q", code, resp.Header.Get("Location"))
	}
	// A signed-in GET never yields a code: it only routes to the consent page.
	code, _, resp := browser.do("GET", authorize, "", nil)
	if code != 302 || !strings.HasPrefix(resp.Header.Get("Location"), "/authorize?") || strings.Contains(resp.Header.Get("Location"), "code=") {
		t.Fatalf("authorize GET: %d %q", code, resp.Header.Get("Location"))
	}
	approval := `{"clientId":"schoty-ios","redirectUri":"schoty://auth/callback","codeChallenge":"` + q.Get("code_challenge") + `","codeChallengeMethod":"S256","state":"state-0123456789abcdef"}`
	if code, _, _ := browser.do("POST", "/api/v4/auth/authorize", approval, map[string]string{"Origin": "https://evil.test"}); code != 403 {
		t.Fatalf("cross-site approval: %d", code)
	}
	approve := func() string {
		t.Helper()
		code, body, _ := browser.do("POST", "/api/v4/auth/authorize", approval, sameOrigin)
		loc, _ := url.Parse(fmt.Sprint(body["redirectTo"]))
		if code != 200 || loc.Scheme != "schoty" || loc.Query().Get("state") != "state-0123456789abcdef" || loc.Query().Get("code") == "" {
			t.Fatalf("approve: %d %v", code, body)
		}
		return loc.Query().Get("code")
	}
	authCode := approve()

	app := &client{t: t, srv: srv}
	exchange := func(c, v string) (int, map[string]any) {
		code, body, _ := app.do("POST", "/api/v4/auth/token", `{"grantType":"authorization_code","code":"`+c+`","codeVerifier":"`+v+`","clientId":"schoty-ios","redirectUri":"schoty://auth/callback","deviceName":"iPhone"}`, nil)
		return code, body
	}
	code, tokens := exchange(authCode, verifier)
	if code != 200 || tokens["tokenType"] != "Bearer" {
		t.Fatalf("exchange: %d %v", code, tokens)
	}
	if code, body := exchange(authCode, verifier); code != 400 || body["code"] != "invalid_grant" {
		t.Fatalf("code replay: %d %v", code, body)
	}
	bearer := func(tok string) map[string]string { return map[string]string{"Authorization": "Bearer " + tok} }
	if code, body, _ := app.do("GET", "/api/v4/me", "", bearer(tokens["accessToken"].(string))); code != 200 || body["email"] != "admin@example.com" {
		t.Fatalf("bearer me: %d %v", code, body)
	}

	refresh := func(rt string) (int, map[string]any) {
		code, body, _ := app.do("POST", "/api/v4/auth/token", `{"grantType":"refresh_token","refreshToken":"`+rt+`"}`, nil)
		return code, body
	}
	code, rotated := refresh(tokens["refreshToken"].(string))
	if code != 200 || rotated["refreshToken"] == tokens["refreshToken"] {
		t.Fatalf("refresh: %d %v", code, rotated)
	}
	// Reusing the old refresh token = theft signal: whole device session revoked.
	if code, _ := refresh(tokens["refreshToken"].(string)); code != 400 {
		t.Fatalf("refresh reuse accepted: %d", code)
	}
	if code, _, _ := app.do("GET", "/api/v4/me", "", bearer(rotated["accessToken"].(string))); code != 401 {
		t.Fatalf("access token survived family revocation: %d", code)
	}
	if code, _ := refresh(rotated["refreshToken"].(string)); code != 400 {
		t.Fatal("rotated refresh token survived family revocation")
	}

	// A stale browser session cannot approve a native sign-in (security review: a request
	// opened from a link, not the app's fresh ephemeral session); re-entering the password does.
	_, _ = d.Owner.Exec(ctx, `UPDATE sessions SET recent_auth_at = now() - interval '1 day' WHERE kind = 'browser'`)
	if code, body, _ := browser.do("POST", "/api/v4/auth/authorize", approval, sameOrigin); code != 403 || body["code"] != "recent_auth_required" {
		t.Fatalf("stale browser session approved a native sign-in: %d %v", code, body)
	}
	if code, _, _ := browser.do("POST", "/api/v4/auth/reauthenticate", `{"password":"correct horse battery staple"}`, sameOrigin); code != 204 {
		t.Fatalf("reauthenticate: %d", code)
	}
	if _, t3 := exchange(approve(), verifier); t3["accessToken"] == nil {
		t.Fatal("approval after re-authentication failed")
	}

	// SSO not configured / cancelled: safe redirects to the login page, never raw errors.
	if code, _, resp := anon.do("GET", "/api/v4/auth/oidc/start?mode=login&next=//evil.example", "", nil); code != 302 || resp.Header.Get("Location") != "/login?error=sso_unavailable" {
		t.Fatalf("oidc start disabled: %d %q", code, resp.Header.Get("Location"))
	}
	if code, _, resp := anon.do("GET", "/api/v4/auth/oidc/callback?error=access_denied", "", nil); code != 302 || resp.Header.Get("Location") != "/login?error=sso_cancelled" {
		t.Fatalf("oidc callback cancelled: %d %q", code, resp.Header.Get("Location"))
	}
	if code, body, _ := anon.do("GET", "/api/v4/instance", "", nil); code != 200 || body["passkeysAvailable"] != false || body["oidcProvider"] != nil {
		t.Fatalf("instance flags: %d %v", code, body)
	}

	// Fresh device: wrong verifier burns the code; bearer logout ends the session.
	c2 := approve()
	if code, _ := exchange(c2, strings.Repeat("w", 64)); code != 400 {
		t.Fatal("wrong verifier accepted")
	}
	if code, _ := exchange(c2, verifier); code != 400 {
		t.Fatal("code usable after failed attempt")
	}
	_, t2 := exchange(approve(), verifier)
	at := t2["accessToken"].(string)
	if code, _, _ := app.do("POST", "/api/v4/auth/logout", "", bearer(at)); code != 204 {
		t.Fatalf("bearer logout: %d", code)
	}
	if code, _, _ := app.do("GET", "/api/v4/me", "", bearer(at)); code != 401 {
		t.Fatal("access token valid after logout")
	}
}

// A01-6, A01-9: a refused sign-in says when to retry, and a browser on this server under
// another address than SCHOTY_BASE_URL is told which address to use.
func TestSignInRefusalsExplainThemselves(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ids := identity.New(d.App)
	base, _ := url.Parse(origin)
	srv := httptest.NewServer(httpserver.New(httpserver.Deps{Log: slog.New(slog.DiscardHandler), Pool: d.App, Version: "t",
		Identity: ids, Sec: httpserver.Security{BaseURL: base}}))
	defer srv.Close()
	c := &client{t: t, srv: srv}
	tok, _ := ids.CreateSetupToken(context.Background())
	setup := `{"setupToken":"` + tok + `","email":"admin@example.com","displayName":"Admin","password":"correct horse battery staple"}`

	if _, body, _ := c.do("POST", "/api/v4/setup", setup, map[string]string{"Origin": "https://evil.test"}); body["title"] != "Cross-site request refused." {
		t.Fatalf("cross-site: %v", body)
	}
	other := map[string]string{"Origin": srv.URL} // the same server, opened by IP
	if code, body, _ := c.do("POST", "/api/v4/setup", setup, other); code != 403 || body["code"] != "csrf_origin_mismatch" ||
		!strings.Contains(body["title"].(string), origin+" (SCHOTY_BASE_URL)") {
		t.Fatalf("other address: %d %v", code, body)
	}
	if code, _, _ := c.do("POST", "/api/v4/setup", setup, sameOrigin); code != 201 {
		t.Fatalf("setup: %d", code)
	}
	wrong := `{"email":"admin@example.com","password":"not the password at all"}`
	var last *http.Response
	var code int
	var body map[string]any
	for range 6 {
		code, body, last = c.do("POST", "/api/v4/auth/login", wrong, sameOrigin)
	}
	if code != 429 || body["code"] != "rate_limited" || last.Header.Get("Retry-After") != "60" {
		t.Fatalf("sixth failure: %d %v %q", code, body, last.Header.Get("Retry-After"))
	}
}

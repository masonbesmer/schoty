//go:build integration

package httpserver_test

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"atlas/internal/db/dbtest"
	"atlas/internal/httpserver"
	"atlas/internal/identity"

	"github.com/descope/virtualwebauthn"
)

const origin = "https://atlas.test"

type client struct {
	t      *testing.T
	srv    *httptest.Server
	cookie string
}

func (c *client) do(method, path, body string, hdr map[string]string) (int, map[string]any, *http.Response) {
	c.t.Helper()
	req, _ := http.NewRequest(method, c.srv.URL+path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	if c.cookie != "" {
		req.Header.Set("Cookie", c.cookie)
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
	d := dbtest.New(t)
	ids := identity.New(d.App)
	base, _ := url.Parse(origin)
	srv := httptest.NewServer(httpserver.New(httpserver.Deps{Log: slog.New(slog.DiscardHandler), Pool: d.App, Version: "t",
		Identity: ids, Sec: httpserver.Security{BaseURL: base}}))
	defer srv.Close()
	c := &client{t: t, srv: srv}

	if code, body, _ := c.do("GET", "/api/v1/instance", "", nil); code != 200 || body["setupRequired"] != true {
		t.Fatalf("instance: %d %v", code, body)
	}
	tok, _ := ids.CreateSetupToken(context.Background())
	setup := `{"setupToken":"` + tok + `","email":"admin@example.com","displayName":"Admin","password":"correct horse battery staple"}`

	if code, body, _ := c.do("POST", "/api/v1/setup", setup, nil); code != 403 || body["code"] != "csrf_origin_mismatch" {
		t.Fatalf("setup without Origin: %d %v", code, body)
	}
	if code, body, _ := c.do("POST", "/api/v1/setup", setup, map[string]string{"Origin": "https://evil.test"}); code != 403 {
		t.Fatalf("setup cross-origin: %d %v", code, body)
	}
	if code, body, _ := c.do("POST", "/api/v1/setup", strings.Replace(setup, tok, "nope", 1), sameOrigin); code != 403 || body["code"] != "invalid_setup_token" {
		t.Fatalf("bad token: %d %v", code, body)
	}
	if code, body, _ := c.do("POST", "/api/v1/setup", strings.Replace(setup, "correct horse battery staple", "short", 1), sameOrigin); code != 422 {
		t.Fatalf("weak password: %d %v", code, body)
	}
	code, body, resp := c.do("POST", "/api/v1/setup", setup, sameOrigin)
	if code != 201 || body["isInstanceAdmin"] != true {
		t.Fatalf("setup: %d %v", code, body)
	}
	sc := resp.Header.Get("Set-Cookie")
	for _, want := range []string{"__Host-atlas_session=", "Path=/", "HttpOnly", "Secure", "SameSite=Lax"} {
		if !strings.Contains(sc, want) {
			t.Fatalf("cookie %q missing %q", sc, want)
		}
	}
	if strings.Contains(sc, "Domain=") {
		t.Fatal("__Host- cookie must not set Domain")
	}
	c.cookie = strings.SplitN(sc, ";", 2)[0]
	if code, _, _ := c.do("POST", "/api/v1/setup", setup, sameOrigin); code != 409 {
		t.Fatalf("second setup: %d", code)
	}

	if code, body, _ := c.do("GET", "/api/v1/me", "", nil); code != 200 || body["email"] != "admin@example.com" {
		t.Fatalf("me: %d %v", code, body)
	}
	if code, body, _ := c.do("GET", "/api/v1/me/sessions", "", nil); code != 200 {
		t.Fatalf("sessions: %d %v", code, body)
	} else if items := body["items"].([]any); len(items) != 1 || items[0].(map[string]any)["current"] != true {
		t.Fatalf("sessions body: %v", body)
	}

	// Login CSRF is refused; wrong password is a generic 401.
	anon := &client{t: t, srv: srv}
	login := `{"email":"admin@example.com","password":"correct horse battery staple"}`
	if code, _, _ := anon.do("POST", "/api/v1/auth/login", login, map[string]string{"Origin": "https://evil.test"}); code != 403 {
		t.Fatalf("login csrf: %d", code)
	}
	if code, body, _ := anon.do("POST", "/api/v1/auth/login", strings.Replace(login, "staple", "stapler", 1), sameOrigin); code != 401 || body["code"] != "invalid_credentials" {
		t.Fatalf("bad login: %d %v", code, body)
	}
	if code, body, resp := anon.do("POST", "/api/v1/auth/login", login, sameOrigin); code != 200 || body["mfaRequired"] != false {
		t.Fatalf("login: %d %v", code, body)
	} else {
		anon.cookie = strings.SplitN(resp.Header.Get("Set-Cookie"), ";", 2)[0]
	}

	// Logout clears the cookie and ends the session server-side.
	code, _, resp = c.do("POST", "/api/v1/auth/logout", "", sameOrigin)
	if code != 204 || !strings.Contains(resp.Header.Get("Set-Cookie"), "Max-Age=0") {
		t.Fatalf("logout: %d %q", code, resp.Header.Get("Set-Cookie"))
	}
	if code, body, _ := c.do("GET", "/api/v1/me", "", nil); code != 401 || body["code"] != "unauthenticated" {
		t.Fatalf("me after logout: %d %v", code, body)
	}
	if code, _, _ := anon.do("GET", "/api/v1/me", "", nil); code != 200 {
		t.Fatal("other session must be unaffected")
	}
}

// An MFA-pending session reaches only the second-factor endpoints and logout.
func TestMFAPendingSessionIsConfined(t *testing.T) {
	d := dbtest.New(t)
	ids := identity.New(d.App, identity.WithMasterKey(make([]byte, 32)))
	base, _ := url.Parse(origin)
	srv := httptest.NewServer(httpserver.New(httpserver.Deps{Log: slog.New(slog.DiscardHandler), Pool: d.App, Identity: ids, Sec: httpserver.Security{BaseURL: base}}))
	defer srv.Close()
	ctx := context.Background()
	tok, _ := ids.CreateSetupToken(ctx)
	admin, _ := ids.Setup(ctx, identity.Meta{}, tok, "admin@example.com", "Admin", "correct horse battery staple")
	p, _ := ids.Authenticate(ctx, admin.Secret)
	_, _ = ids.BeginTOTP(ctx, identity.Meta{}, p, "Atlas")
	_, _ = d.Owner.Exec(ctx, `UPDATE totp_factors SET confirmed_at = now()`)

	c := &client{t: t, srv: srv}
	code, body, resp := c.do("POST", "/api/v1/auth/login", `{"email":"admin@example.com","password":"correct horse battery staple"}`, sameOrigin)
	if code != 200 || body["mfaRequired"] != true || body["user"] != nil {
		t.Fatalf("login: %d %v", code, body)
	}
	c.cookie = strings.SplitN(resp.Header.Get("Set-Cookie"), ";", 2)[0]
	for _, path := range []string{"/api/v1/me", "/api/v1/me/sessions"} {
		if code, body, _ := c.do("GET", path, "", nil); code != 401 || body["code"] != "mfa_required" {
			t.Fatalf("%s with pending session: %d %v", path, code, body)
		}
	}
	if code, _, _ := c.do("POST", "/api/v1/admin/invites", `{"email":"x@example.com"}`, sameOrigin); code != 401 {
		t.Fatalf("admin action with pending session: %d", code)
	}
	if code, body, _ := c.do("POST", "/api/v1/auth/totp/verify", `{"code":"000000"}`, sameOrigin); code != 400 || body["code"] != "invalid_code" {
		t.Fatalf("verify wrong code: %d %v", code, body)
	}
}

func TestPasskeyOverHTTP(t *testing.T) {
	d := dbtest.New(t)
	base, _ := url.Parse(origin)
	ids := identity.New(d.App, identity.WithWebAuthn(base))
	srv := httptest.NewServer(httpserver.New(httpserver.Deps{Log: slog.New(slog.DiscardHandler), Pool: d.App, Identity: ids, Sec: httpserver.Security{BaseURL: base}}))
	defer srv.Close()
	ctx := context.Background()
	tok, _ := ids.CreateSetupToken(ctx)
	admin, _ := ids.Setup(ctx, identity.Meta{}, tok, "admin@example.com", "Admin", "correct horse battery staple")
	c := &client{t: t, srv: srv, cookie: "__Host-atlas_session=" + admin.Secret}
	rp := virtualwebauthn.RelyingParty{ID: "atlas.test", Name: "Atlas", Origin: origin}
	dev := virtualwebauthn.NewAuthenticatorWithOptions(virtualwebauthn.AuthenticatorOptions{UserHandle: admin.User.WebauthnHandle})
	cred := virtualwebauthn.NewCredential(virtualwebauthn.KeyTypeEC2)

	code, body, _ := c.do("POST", "/api/v1/me/passkeys/options", "", sameOrigin)
	if code != 200 {
		t.Fatalf("options: %d %v", code, body)
	}
	optsJSON, _ := json.Marshal(body["options"])
	att, err := virtualwebauthn.ParseAttestationOptions(string(optsJSON))
	if err != nil {
		t.Fatal(err)
	}
	reg := `{"ceremony":"` + body["ceremony"].(string) + `","name":"Laptop","credential":` + virtualwebauthn.CreateAttestationResponse(rp, dev, cred, *att) + `}`
	if code, body, _ := c.do("POST", "/api/v1/me/passkeys", reg, sameOrigin); code != 201 {
		t.Fatalf("register: %d %v", code, body)
	}
	dev.AddCredential(cred)

	anon := &client{t: t, srv: srv}
	code, body, _ = anon.do("POST", "/api/v1/auth/passkey/options", "", sameOrigin)
	if code != 200 {
		t.Fatalf("login options: %d %v", code, body)
	}
	optsJSON, _ = json.Marshal(body["options"])
	ass, err := virtualwebauthn.ParseAssertionOptions(string(optsJSON))
	if err != nil {
		t.Fatal(err)
	}
	login := `{"ceremony":"` + body["ceremony"].(string) + `","credential":` + virtualwebauthn.CreateAssertionResponse(rp, dev, cred, *ass) + `}`
	code, body, resp := anon.do("POST", "/api/v1/auth/passkey", login, sameOrigin)
	if code != 200 || body["email"] != "admin@example.com" || !strings.Contains(resp.Header.Get("Set-Cookie"), "__Host-atlas_session=") {
		t.Fatalf("passkey login: %d %v", code, body)
	}
	if code, body, _ := anon.do("POST", "/api/v1/auth/passkey", login, sameOrigin); code != 400 || body["code"] != "ceremony_expired" {
		t.Fatalf("replayed assertion: %d %v", code, body)
	}
	if code, body, _ := c.do("GET", "/api/v1/me/passkeys", "", nil); code != 200 || len(body["items"].([]any)) != 1 {
		t.Fatalf("list: %d %v", code, body)
	}
}

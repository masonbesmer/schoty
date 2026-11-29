// Command authpoc is the P0-5 proof for native sign-in on a trusted LAN hostname:
// passkey registration/sign-in on the server's own HTTPS page, opened by the iOS app in
// ASWebAuthenticationSession, then a one-time code + PKCE exchange (internal/identity/nativeauth).
//
// It is a proof binary, not the product server: one in-memory demo account, no
// persistence. P1-2 replaces it with the real identity module. It never runs without TLS.
package main

import (
	"context"
	"crypto/rand"
	"crypto/tls"
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"html/template"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"sync"
	"time"

	"atlas/internal/identity/nativeauth"

	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"
	"github.com/google/uuid"
)

//go:embed page.html
var pageHTML string

//go:embed page.js
var pageJS []byte

// Attribute names must not contain "uri"/"url"/"src": html/template would treat them as
// URLs and replace the custom-scheme callback with "#ZgotmplZ" (found on device, P0-5).
var page = template.Must(template.New("p").Parse(pageHTML))

type user struct {
	id    uuid.UUID
	creds []webauthn.Credential
}

func (u *user) WebAuthnID() []byte                         { return u.id[:] }
func (u *user) WebAuthnName() string                       { return "poc-user" }
func (u *user) WebAuthnDisplayName() string                { return "Atlas POC user" }
func (u *user) WebAuthnCredentials() []webauthn.Credential { return u.creds }

type app struct {
	mu       sync.Mutex
	wa       *webauthn.WebAuthn
	user     *user
	sessions map[string]*webauthn.SessionData // ceremony id -> session, single use
	auth     *nativeauth.Service
}

func main() {
	host := os.Getenv("ATLAS_POC_HOST") // e.g. atlas.example.lan
	cert, key := os.Getenv("ATLAS_TLS_CERT_FILE"), os.Getenv("ATLAS_TLS_KEY_FILE")
	listen := os.Getenv("ATLAS_LISTEN")
	if host == "" || cert == "" || key == "" || listen == "" {
		slog.Error("set ATLAS_POC_HOST, ATLAS_LISTEN, ATLAS_TLS_CERT_FILE, ATLAS_TLS_KEY_FILE")
		os.Exit(2)
	}
	_, port, _ := splitPort(listen)
	origin := "https://" + host
	if port != "443" {
		origin += ":" + port
	}
	wa, err := webauthn.New(&webauthn.Config{RPID: host, RPDisplayName: "Atlas", RPOrigins: []string{origin}})
	if err != nil {
		slog.Error("webauthn config", "err", err)
		os.Exit(1)
	}
	a := &app{
		// Fixed demo user handle: re-registering after a restart replaces the device's passkey
		// instead of leaving an orphan (the proof keeps credentials in memory only).
		wa: wa, user: &user{id: uuid.MustParse("6a7e1c52-0d2b-4b8e-9f5a-3c1d2e4f5a60")}, sessions: map[string]*webauthn.SessionData{},
		auth: &nativeauth.Service{Store: newMemStore(), Clients: map[string]nativeauth.Client{
			"atlas-ios": {ID: "atlas-ios", RedirectURIs: []string{"atlas://auth/callback"}},
		}},
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/v1/health", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, map[string]string{"status": "ok", "version": "authpoc"})
	})
	mux.HandleFunc("GET /auth/authorize", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		w.Header().Set("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'")
		w.Header().Set("Referrer-Policy", "no-referrer")
		_ = page.Execute(w, map[string]string{
			"ClientID": q.Get("client_id"), "RedirectURI": q.Get("redirect_uri"),
			"Challenge": q.Get("code_challenge"), "Method": q.Get("code_challenge_method"), "State": q.Get("state"),
			"Registered": map[bool]string{true: "yes", false: "no"}[len(a.user.creds) > 0],
		})
	})
	mux.HandleFunc("GET /auth/page.js", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/javascript")
		_, _ = w.Write(pageJS)
	})
	mux.HandleFunc("POST /auth/passkey/register/begin", a.registerBegin)
	mux.HandleFunc("POST /auth/passkey/register/finish", a.registerFinish)
	mux.HandleFunc("POST /auth/passkey/login/begin", a.loginBegin)
	mux.HandleFunc("POST /auth/passkey/login/finish", a.loginFinish)
	mux.HandleFunc("POST /auth/token", a.token)

	srv := &http.Server{Addr: listen, Handler: sameOrigin(origin, mux), ReadHeaderTimeout: 10 * time.Second,
		TLSConfig: &tls.Config{MinVersion: tls.VersionTLS12}}
	slog.Info("authpoc listening", "origin", origin)
	if err := srv.ListenAndServeTLS(cert, key); err != nil {
		slog.Error("stopped", "err", err)
		os.Exit(1)
	}
}

// sameOrigin rejects cross-origin POSTs (CSRF) except the token endpoint, which the
// native client calls without an Origin header and which is protected by PKCE.
func sameOrigin(origin string, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost && r.URL.Path != "/auth/token" && r.Header.Get("Origin") != origin {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (a *app) stash(s *webauthn.SessionData) string {
	id := token()
	a.mu.Lock()
	a.sessions[id] = s
	a.mu.Unlock()
	return id
}

func (a *app) take(id string) *webauthn.SessionData {
	a.mu.Lock()
	defer a.mu.Unlock()
	s := a.sessions[id]
	delete(a.sessions, id)
	return s
}

func (a *app) registerBegin(w http.ResponseWriter, _ *http.Request) {
	opts, s, err := a.wa.BeginRegistration(a.user,
		webauthn.WithResidentKeyRequirement(protocol.ResidentKeyRequirementRequired),
		webauthn.WithAuthenticatorSelection(protocol.AuthenticatorSelection{UserVerification: protocol.VerificationRequired, ResidentKey: protocol.ResidentKeyRequirementRequired}))
	if err != nil {
		fail(w, "register begin", err)
		return
	}
	writeJSON(w, map[string]any{"ceremony": a.stash(s), "options": opts})
}

func (a *app) registerFinish(w http.ResponseWriter, r *http.Request) {
	s := a.take(r.URL.Query().Get("ceremony"))
	if s == nil {
		http.Error(w, "unknown ceremony", http.StatusBadRequest)
		return
	}
	cred, err := a.wa.FinishRegistration(a.user, *s, r)
	if err != nil {
		fail(w, "register finish", err)
		return
	}
	a.mu.Lock()
	a.user.creds = append(a.user.creds, *cred)
	a.mu.Unlock()
	slog.Info("PASSKEY registered", "credentials", len(a.user.creds), "uv", cred.Flags.UserVerified)
	writeJSON(w, map[string]bool{"ok": true})
}

func (a *app) loginBegin(w http.ResponseWriter, _ *http.Request) {
	opts, s, err := a.wa.BeginDiscoverableLogin(webauthn.WithUserVerification(protocol.VerificationRequired))
	if err != nil {
		fail(w, "login begin", err)
		return
	}
	writeJSON(w, map[string]any{"ceremony": a.stash(s), "options": opts})
}

func (a *app) loginFinish(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	s := a.take(q.Get("ceremony"))
	if s == nil {
		http.Error(w, "unknown ceremony", http.StatusBadRequest)
		return
	}
	handler := func(_, userHandle []byte) (webauthn.User, error) {
		if string(userHandle) != string(a.user.WebAuthnID()) {
			return nil, protocol.ErrBadRequest.WithDetails("unknown user")
		}
		return a.user, nil
	}
	if _, _, err := a.wa.FinishPasskeyLogin(handler, *s, r); err != nil {
		fail(w, "login finish", err)
		return
	}
	code, err := a.auth.IssueCode(r.Context(), a.user.id, q.Get("client_id"), q.Get("redirect_uri"), q.Get("code_challenge"), q.Get("code_challenge_method"))
	if err != nil {
		fail(w, "issue code", err)
		return
	}
	cb, _ := url.Parse(q.Get("redirect_uri"))
	v := url.Values{"code": {code}, "state": {q.Get("state")}}
	cb.RawQuery = v.Encode()
	slog.Info("PASSKEY assertion verified; code issued")
	writeJSON(w, map[string]string{"redirect": cb.String()})
}

func (a *app) token(w http.ResponseWriter, r *http.Request) {
	if err := r.ParseForm(); err != nil {
		http.Error(w, "bad form", http.StatusBadRequest)
		return
	}
	f := r.PostForm
	t, err := a.auth.Exchange(r.Context(), f.Get("code"), f.Get("code_verifier"), f.Get("client_id"), f.Get("redirect_uri"))
	if err != nil {
		slog.Warn("TOKEN exchange rejected", "err", err)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte(`{"error":"invalid_grant"}`))
		return
	}
	slog.Info("TOKEN exchange ok")
	writeJSON(w, map[string]string{"user_id": t.UserID.String(), "refresh_token": t.RefreshToken})
}

func fail(w http.ResponseWriter, step string, err error) {
	slog.Warn("ceremony failed", "step", step, "err", err)
	http.Error(w, step+" failed", http.StatusBadRequest)
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(v)
}

func token() string {
	b := make([]byte, 24)
	_, _ = rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

func splitPort(addr string) (string, string, error) {
	u, err := url.Parse("//" + addr)
	if err != nil {
		return "", "", err
	}
	return u.Hostname(), u.Port(), nil
}

// memStore: single-process store with the atomicity nativeauth.Store requires.
type memStore struct {
	mu      sync.Mutex
	codes   map[[32]byte]nativeauth.CodeGrant
	refresh map[[32]byte]refresh
	revoked map[uuid.UUID]bool
}

type refresh struct {
	family, user      uuid.UUID
	used              bool
	expires, deadline time.Time
}

func newMemStore() *memStore {
	return &memStore{codes: map[[32]byte]nativeauth.CodeGrant{}, refresh: map[[32]byte]refresh{}, revoked: map[uuid.UUID]bool{}}
}

func (m *memStore) PutCode(_ context.Context, h [32]byte, g nativeauth.CodeGrant) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.codes[h] = g
	return nil
}

func (m *memStore) TakeCode(_ context.Context, h [32]byte) (nativeauth.CodeGrant, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	g, ok := m.codes[h]
	if !ok {
		return g, nativeauth.ErrNotFound
	}
	delete(m.codes, h)
	return g, nil
}

func (m *memStore) PutRefresh(_ context.Context, h [32]byte, fam, u uuid.UUID, exp, deadline time.Time) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.refresh[h] = refresh{family: fam, user: u, expires: exp, deadline: deadline}
	return nil
}

func (m *memStore) RotateRefresh(_ context.Context, old, next [32]byte, idle time.Duration, now time.Time) (uuid.UUID, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	t, ok := m.refresh[old]
	if !ok || m.revoked[t.family] || !now.Before(t.expires) || !now.Before(t.deadline) {
		return uuid.Nil, nativeauth.ErrNotFound
	}
	if t.used {
		m.revoked[t.family] = true
		return uuid.Nil, nativeauth.ErrTokenReuse
	}
	t.used = true
	m.refresh[old] = t
	m.refresh[next] = refresh{family: t.family, user: t.user, expires: nativeauth.Earliest(now.Add(idle), t.deadline), deadline: t.deadline}
	return t.user, nil
}

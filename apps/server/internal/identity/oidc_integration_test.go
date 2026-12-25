//go:build integration

package identity_test

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sync"
	"testing"
	"time"

	"schoty/internal/db/dbtest"
	"schoty/internal/identity"

	"github.com/go-jose/go-jose/v4"
)

// fakeIdP is a minimal OpenID provider for tests: discovery, JWKS, PKCE-checked token
// endpoint, RS256 ID tokens. Tamper fields let tests forge bad tokens.
type fakeIdP struct {
	srv   *httptest.Server
	key   *rsa.PrivateKey
	mu    sync.Mutex
	codes map[string]grant
	// tampering
	audience, issuer, nonceOverride string
	claims                          map[string]map[string]any // extra ID-token claims per subject; a nil value removes one
}

type grant struct{ sub, nonce, challenge string }

func newIdP(t *testing.T) *fakeIdP {
	key, _ := rsa.GenerateKey(rand.Reader, 2048)
	f := &fakeIdP{key: key, codes: map[string]grant{}, claims: map[string]map[string]any{}}
	mux := http.NewServeMux()
	f.srv = httptest.NewTLSServer(mux)
	t.Cleanup(f.srv.Close)
	mux.HandleFunc("/.well-known/openid-configuration", func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{"issuer": f.srv.URL, "authorization_endpoint": f.srv.URL + "/authorize",
			"token_endpoint": f.srv.URL + "/token", "jwks_uri": f.srv.URL + "/jwks", "id_token_signing_alg_values_supported": []string{"RS256"}})
	})
	mux.HandleFunc("/jwks", func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(jose.JSONWebKeySet{Keys: []jose.JSONWebKey{{Key: &key.PublicKey, KeyID: "k1", Algorithm: "RS256", Use: "sig"}}})
	})
	mux.HandleFunc("/token", func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		f.mu.Lock()
		g, ok := f.codes[r.PostForm.Get("code")]
		delete(f.codes, r.PostForm.Get("code"))
		f.mu.Unlock()
		sum := sha256.Sum256([]byte(r.PostForm.Get("code_verifier")))
		if !ok || base64.RawURLEncoding.EncodeToString(sum[:]) != g.challenge {
			w.WriteHeader(400)
			_, _ = w.Write([]byte(`{"error":"invalid_grant"}`))
			return
		}
		iss, aud, nonce := f.srv.URL, "schoty-test", g.nonce
		if f.issuer != "" {
			iss = f.issuer
		}
		if f.audience != "" {
			aud = f.audience
		}
		if f.nonceOverride != "" {
			nonce = f.nonceOverride
		}
		all := map[string]any{"iss": iss, "sub": g.sub, "aud": aud, "nonce": nonce,
			"iat": time.Now().Unix(), "exp": time.Now().Add(5 * time.Minute).Unix(), "email": g.sub + "@idp.example"}
		f.mu.Lock()
		for k, v := range f.claims[g.sub] {
			if v == nil {
				delete(all, k)
			} else {
				all[k] = v
			}
		}
		f.mu.Unlock()
		claims, _ := json.Marshal(all)
		signer, _ := jose.NewSigner(jose.SigningKey{Algorithm: jose.RS256, Key: f.key}, (&jose.SignerOptions{}).WithType("JWT").WithHeader("kid", "k1"))
		jws, _ := signer.Sign(claims)
		idt, _ := jws.CompactSerialize()
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"access_token": "at", "token_type": "Bearer", "expires_in": 300, "id_token": idt})
	})
	return f
}

// approve simulates the user signing in at the IdP: returns code and state for the callback.
func (f *fakeIdP) approve(t *testing.T, authURL, sub string) (code, state string) {
	t.Helper()
	u, err := url.Parse(authURL)
	if err != nil {
		t.Fatal(err)
	}
	q := u.Query()
	if q.Get("code_challenge_method") != "S256" || q.Get("redirect_uri") != "https://schoty.test/api/v4/auth/oidc/callback" {
		t.Fatalf("authorize request: %v", q)
	}
	code = "code-" + sub + "-" + q.Get("state")[:8]
	f.mu.Lock()
	f.codes[code] = grant{sub: sub, nonce: q.Get("nonce"), challenge: q.Get("code_challenge")}
	f.mu.Unlock()
	return code, q.Get("state")
}

func oidcService(t *testing.T, d *dbtest.DB, idp *fakeIdP) *identity.Service {
	return identity.New(d.App, identity.WithOIDC(identity.OIDCConfig{Issuer: idp.srv.URL, ClientID: "schoty-test", ClientSecret: "s",
		RedirectURL: "https://schoty.test/api/v4/auth/oidc/callback", HTTPClient: idp.srv.Client()}))
}

func TestOIDCExplicitLinkingAndLogin(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := context.Background()
	idp := newIdP(t)
	s := oidcService(t, d, idp)
	admin := setupAdmin(t, s)
	ap, _ := s.Authenticate(ctx, admin.Secret)

	// An identity without an email can be neither linked nor provisioned.
	idp.claims["nomail"] = map[string]any{"email": nil}
	authURL, bind, err := s.OIDCStart(ctx, nil, "login", "/board")
	if err != nil {
		t.Fatal(err)
	}
	code, state := idp.approve(t, authURL, "nomail")
	if _, err := s.OIDCCallback(ctx, meta("10.0.0.1"), code, state, bind, nil); !errors.Is(err, identity.ErrOIDCNotLinked) {
		t.Fatalf("unlinked login: %v", err)
	}
	var users int
	_ = d.Owner.QueryRow(ctx, `SELECT count(*) FROM users`).Scan(&users)
	if users != 1 {
		t.Fatal("an identity without an email must not create an account")
	}

	// Identity-link CSRF: the attacker starts a link flow in their own browser and lures the
	// victim's browser to the callback. No binding cookie / different user => refused.
	authURL, bind, _ = s.OIDCStart(ctx, &ap, "link", "/settings")
	code, state = idp.approve(t, authURL, "alice")
	if _, err := s.OIDCCallback(ctx, meta("10.0.0.9"), code, state, "", &ap); !errors.Is(err, identity.ErrOIDCFailed) {
		t.Fatalf("callback without browser binding: %v", err)
	}
	authURL, bind, _ = s.OIDCStart(ctx, &ap, "link", "/settings")
	code, state = idp.approve(t, authURL, "alice")
	if _, err := s.OIDCCallback(ctx, meta("10.0.0.9"), code, state, bind, nil); !errors.Is(err, identity.ErrOIDCFailed) {
		t.Fatalf("link callback without the initiating session: %v", err)
	}

	// Link from a recently-authenticated session, in the same browser.
	authURL, bind, _ = s.OIDCStart(ctx, &ap, "link", "/settings")
	code, state = idp.approve(t, authURL, "alice")
	if res, err := s.OIDCCallback(ctx, meta("10.0.0.1"), code, state, bind, &ap); err != nil || res.Mode != "link" || res.Next != "/settings" {
		t.Fatalf("link: %v %+v", err, res)
	}
	if _, err := s.OIDCCallback(ctx, meta("10.0.0.1"), code, state, bind, &ap); !errors.Is(err, identity.ErrCeremonyExpired) {
		t.Fatalf("state replay: %v", err)
	}

	// Login CSRF: a valid code+state from someone else's flow fails without their cookie.
	authURL, _, _ = s.OIDCStart(ctx, nil, "login", "/board")
	code, state = idp.approve(t, authURL, "alice")
	if _, err := s.OIDCCallback(ctx, meta("10.0.0.9"), code, state, "victim-cookie-value", nil); !errors.Is(err, identity.ErrOIDCFailed) {
		t.Fatalf("login CSRF: %v", err)
	}

	// Now login works and lands on the requested page.
	authURL, bind, _ = s.OIDCStart(ctx, nil, "login", "/board")
	code, state = idp.approve(t, authURL, "alice")
	res, err := s.OIDCCallback(ctx, meta("10.0.0.1"), code, state, bind, nil)
	if err != nil || res.Session == nil || res.Session.User.ID != admin.User.ID || res.Next != "/board" {
		t.Fatalf("login: %v %+v", err, res)
	}

	// The same IdP identity cannot be attached to a second account.
	inv, _ := s.CreateInvite(ctx, meta("10.0.0.1"), ap, "bob@example.com")
	bob, _ := s.RedeemInvite(ctx, meta("10.0.0.2"), inv.Token, "Bob", pw)
	bp, _ := s.Authenticate(ctx, bob.Secret)
	authURL, bind, _ = s.OIDCStart(ctx, &bp, "link", "/")
	code, state = idp.approve(t, authURL, "alice")
	if _, err := s.OIDCCallback(ctx, meta("10.0.0.2"), code, state, bind, &bp); !errors.Is(err, identity.ErrOIDCAlreadyLinked) {
		t.Fatalf("double link: %v", err)
	}

	// Linking needs a recent sign-in.
	_, _ = d.Owner.Exec(ctx, `UPDATE sessions SET recent_auth_at = now() - interval '11 minutes'`)
	stale, _ := s.Authenticate(ctx, admin.Secret)
	if _, _, err := s.OIDCStart(ctx, &stale, "link", "/"); !errors.Is(err, identity.ErrRecentAuthRequired) {
		t.Fatalf("stale link: %v", err)
	}
}

func TestOIDCRejectsForgedTokens(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := context.Background()
	idp := newIdP(t)
	s := oidcService(t, d, idp)
	admin := setupAdmin(t, s)
	_, _ = d.Owner.Exec(ctx, `INSERT INTO oidc_identities (issuer, subject, user_id) VALUES ($1, 'alice', $2)`, idp.srv.URL, admin.User.ID)

	try := func(tamper func()) error {
		idp.audience, idp.issuer, idp.nonceOverride = "", "", ""
		tamper()
		authURL, bind, _ := s.OIDCStart(ctx, nil, "login", "/")
		code, state := idp.approve(t, authURL, "alice")
		_, err := s.OIDCCallback(ctx, meta("10.0.0.1"), code, state, bind, nil)
		return err
	}
	if err := try(func() {}); err != nil {
		t.Fatalf("baseline login: %v", err)
	}
	for name, tamper := range map[string]func(){
		"wrong audience": func() { idp.audience = "another-client" },
		"wrong issuer":   func() { idp.issuer = "https://evil.example" },
		"wrong nonce":    func() { idp.nonceOverride = "replayed-nonce" },
	} {
		if err := try(tamper); !errors.Is(err, identity.ErrOIDCFailed) {
			t.Errorf("%s accepted: %v", name, err)
		}
	}
	// PKCE: a code redeemed with someone else's verifier fails at the IdP.
	authURL, bind, _ := s.OIDCStart(ctx, nil, "login", "/")
	u, _ := url.Parse(authURL)
	q := u.Query()
	q.Set("code_challenge", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")
	u.RawQuery = q.Encode()
	code, state := idp.approve(t, u.String(), "alice")
	if _, err := s.OIDCCallback(ctx, meta("10.0.0.1"), code, state, bind, nil); !errors.Is(err, identity.ErrOIDCFailed) {
		t.Fatalf("PKCE mismatch accepted: %v", err)
	}
}

func TestSafeNext(t *testing.T) {
	t.Parallel()
	for in, want := range map[string]string{
		"/board": "/board", "/workspaces/a/board?view=1#x": "/workspaces/a/board?view=1#x", "": "/",
		"//evil.example": "/", "https://evil.example": "/", "/\\evil": "/", "/a\r\nSet-Cookie: x": "/",
		"/\tevil": "/", "/ /evil": "/", "/%0d%0aX:y": "/%0d%0aX:y", "/\x00": "/", "javascript:alert(1)": "/", "/\u00a0x": "/\u00a0x",
	} {
		if got := identity.SafeNext(in); got != want {
			t.Errorf("SafeNext(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestOIDCProvisioningLinkingAndGroups(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := context.Background()
	idp := newIdP(t)
	s := identity.New(d.App, identity.WithOIDC(identity.OIDCConfig{Issuer: idp.srv.URL, ClientID: "schoty-test", ClientSecret: "s",
		RedirectURL: "https://schoty.test/api/v4/auth/oidc/callback", HTTPClient: idp.srv.Client(),
		UserGroup: "schoty-users", AdminGroup: "schoty-admins"}))
	users, admins := []any{"schoty-users"}, []any{"schoty-users", "schoty-admins"}
	login := func(sub string, claims map[string]any) (identity.OIDCResult, error) {
		t.Helper()
		idp.claims[sub] = claims
		authURL, bind, err := s.OIDCStart(ctx, nil, "login", "/")
		if err != nil {
			t.Fatal(err)
		}
		code, state := idp.approve(t, authURL, sub)
		return s.OIDCCallback(ctx, meta("10.0.0.1"), code, state, bind, nil)
	}
	isAdmin := func(id any) (admin bool) {
		t.Helper()
		if err := d.Owner.QueryRow(ctx, `SELECT is_instance_admin FROM users WHERE id = $1`, id).Scan(&admin); err != nil {
			t.Fatal(err)
		}
		return admin
	}

	if _, err := login("outsider", map[string]any{"groups": []any{"other"}}); !errors.Is(err, identity.ErrOIDCNotAllowed) {
		t.Fatalf("outside the user group: %v", err)
	}
	// Before setup only a member of the admin group can claim the instance.
	if _, err := login("early", map[string]any{"groups": users, "email_verified": true}); !errors.Is(err, identity.ErrOIDCNotAllowed) {
		t.Fatalf("non-admin claimed the instance: %v", err)
	}
	root, err := login("root", map[string]any{"groups": admins, "email": "root@corp.example", "email_verified": true, "name": "Root"})
	if err != nil || root.Session == nil || !isAdmin(root.Session.User.ID) || root.Session.User.DisplayName != "Root" {
		t.Fatalf("first sign-on: %v %+v", err, root)
	}
	if required, _ := s.SetupRequired(ctx); required {
		t.Fatal("first sign-on must complete setup")
	}
	// An unverified email is neither linked nor used for a new account.
	if _, err := login("carol", map[string]any{"groups": users}); !errors.Is(err, identity.ErrOIDCNotLinked) {
		t.Fatalf("provisioned with an unverified email: %v", err)
	}
	carol, err := login("carol", map[string]any{"groups": users, "email_verified": true})
	if err != nil || isAdmin(carol.Session.User.ID) {
		t.Fatalf("provisioned member: %v", err)
	}
	if again, err := login("carol", map[string]any{"groups": users}); err != nil || again.Session.User.ID != carol.Session.User.ID {
		t.Fatalf("second sign-on must reuse the account: %v", err)
	}

	// A local account links by verified email only.
	rp, _ := s.Authenticate(ctx, root.Session.Secret)
	inv, err := s.CreateInvite(ctx, meta("10.0.0.1"), rp, "dave@corp.example")
	if err != nil {
		t.Fatal(err)
	}
	dave, err := s.RedeemInvite(ctx, meta("10.0.0.2"), inv.Token, "Dave", pw)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := login("dave-sso", map[string]any{"groups": users, "email": "Dave@corp.example", "email_verified": false}); !errors.Is(err, identity.ErrOIDCNotLinked) {
		t.Fatalf("unverified email linked: %v", err)
	}
	if res, err := login("dave-sso", map[string]any{"groups": users, "email": "Dave@corp.example", "email_verified": true}); err != nil || res.Session.User.ID != dave.User.ID {
		t.Fatalf("verified email link: %v", err)
	}

	// The admin group is synced at each sign-on, never removing the last administrator.
	if _, err := login("carol", map[string]any{"groups": admins}); err != nil || !isAdmin(carol.Session.User.ID) {
		t.Fatalf("grant: %v", err)
	}
	if _, err := login("root", map[string]any{"groups": users, "email": "root@corp.example"}); err != nil || isAdmin(root.Session.User.ID) {
		t.Fatalf("revoke: %v", err)
	}
	if _, err := login("carol", map[string]any{"groups": users}); err != nil || !isAdmin(carol.Session.User.ID) {
		t.Fatalf("last administrator removed: %v", err)
	}

	// An account made through sign-on sets a password with its recent sign-in, then changes it with the old one.
	fresh, err := login("carol", map[string]any{"groups": users})
	if err != nil {
		t.Fatal(err)
	}
	cp, _ := s.Authenticate(ctx, fresh.Session.Secret)
	if has, _ := s.HasPassword(ctx, cp.UserID); has {
		t.Fatal("provisioned account has a password")
	}
	if err := s.UnlinkSSO(ctx, meta("10.0.0.1"), cp); !errors.Is(err, identity.ErrPasswordRequired) {
		t.Fatalf("unlink without a password: %v", err)
	}
	if err := s.ChangePassword(ctx, meta("10.0.0.1"), cp, "", pw); err != nil {
		t.Fatalf("set password: %v", err)
	}
	if err := s.ChangePassword(ctx, meta("10.0.0.1"), cp, "", pw+"x"); !errors.Is(err, identity.ErrInvalidLogin) {
		t.Fatalf("change without the current password: %v", err)
	}
	if err := s.ChangePassword(ctx, meta("10.0.0.1"), cp, pw, pw+"x"); err != nil {
		t.Fatalf("change: %v", err)
	}
	if _, err := s.Login(ctx, meta("10.0.0.3"), "carol@idp.example", pw+"x"); err != nil {
		t.Fatalf("password sign-in: %v", err)
	}
}

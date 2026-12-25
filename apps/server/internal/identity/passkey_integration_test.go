//go:build integration

package identity_test

import (
	"context"
	"errors"
	"net/url"
	"testing"

	"schoty/internal/db/dbtest"
	"schoty/internal/identity"

	"github.com/descope/virtualwebauthn"
)

var rp = virtualwebauthn.RelyingParty{ID: "schoty.test", Name: "Schoty", Origin: "https://schoty.test"}

type device struct {
	auth virtualwebauthn.Authenticator
	cred virtualwebauthn.Credential
}

func register(t *testing.T, s *identity.Service, p identity.Principal, handle []byte, rp virtualwebauthn.RelyingParty, uv bool) (*device, error) {
	t.Helper()
	ctx := context.Background()
	ceremony, opts, err := s.BeginPasskeyRegistration(ctx, p)
	if err != nil {
		return nil, err
	}
	att, err := virtualwebauthn.ParseAttestationOptions(string(opts))
	if err != nil {
		t.Fatal(err)
	}
	d := &device{auth: virtualwebauthn.NewAuthenticatorWithOptions(virtualwebauthn.AuthenticatorOptions{UserHandle: handle, UserNotVerified: !uv}), cred: virtualwebauthn.NewCredential(virtualwebauthn.KeyTypeEC2)}
	resp := virtualwebauthn.CreateAttestationResponse(rp, d.auth, d.cred, *att)
	if err := s.FinishPasskeyRegistration(ctx, meta("10.0.0.1"), p, ceremony, "Test key", []byte(resp)); err != nil {
		return nil, err
	}
	d.auth.AddCredential(d.cred)
	return d, nil
}

func login(t *testing.T, s *identity.Service, d *device, rp virtualwebauthn.RelyingParty) (identity.SessionResult, string, string, error) {
	t.Helper()
	ctx := context.Background()
	ceremony, opts, err := s.BeginPasskeyLogin(ctx, meta("10.0.0.5"))
	if err != nil {
		t.Fatal(err)
	}
	ass, err := virtualwebauthn.ParseAssertionOptions(string(opts))
	if err != nil {
		t.Fatal(err)
	}
	resp := virtualwebauthn.CreateAssertionResponse(rp, d.auth, d.cred, *ass)
	res, err := s.FinishPasskeyLogin(ctx, meta("10.0.0.5"), ceremony, []byte(resp))
	return res, ceremony, resp, err
}

func TestPasskeyRegistrationAndLogin(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := context.Background()
	base, _ := url.Parse("https://schoty.test")
	s := identity.New(d.App, identity.WithWebAuthn(base))
	admin := setupAdmin(t, s)
	p, _ := s.Authenticate(ctx, admin.Secret)

	if _, err := register(t, s, p, admin.User.WebauthnHandle, virtualwebauthn.RelyingParty{ID: "schoty.test", Name: "x", Origin: "https://evil.test"}, true); !errors.Is(err, identity.ErrPasskeyFailed) {
		t.Fatalf("wrong-origin registration: %v", err)
	}
	if _, err := register(t, s, p, admin.User.WebauthnHandle, rp, false); !errors.Is(err, identity.ErrPasskeyFailed) {
		t.Fatalf("registration without user verification: %v", err)
	}
	dev, err := register(t, s, p, admin.User.WebauthnHandle, rp, true)
	if err != nil {
		t.Fatal(err)
	}
	keys, _ := s.Passkeys(ctx, p)
	if len(keys) != 1 || keys[0].Name != "Test key" {
		t.Fatalf("passkeys: %+v", keys)
	}

	res, ceremony, resp, err := login(t, s, dev, rp)
	if err != nil || res.User.ID != admin.User.ID || res.MFARequired {
		t.Fatalf("passkey login: %v", err)
	}
	if _, err := s.FinishPasskeyLogin(ctx, meta("10.0.0.5"), ceremony, []byte(resp)); !errors.Is(err, identity.ErrCeremonyExpired) {
		t.Fatalf("ceremony replay: %v", err)
	}
	if _, _, _, err := login(t, s, dev, virtualwebauthn.RelyingParty{ID: "schoty.test", Name: "x", Origin: "https://evil.test"}); !errors.Is(err, identity.ErrPasskeyFailed) {
		t.Fatalf("phished assertion (wrong origin): %v", err)
	}

	// A failed assertion consumes its ceremony: no retries against the same challenge.
	ceremony2, opts2, _ := s.BeginPasskeyLogin(ctx, meta("10.0.0.6"))
	ass2, _ := virtualwebauthn.ParseAssertionOptions(string(opts2))
	evil := virtualwebauthn.CreateAssertionResponse(virtualwebauthn.RelyingParty{ID: "schoty.test", Name: "x", Origin: "https://evil.test"}, dev.auth, dev.cred, *ass2)
	if _, err := s.FinishPasskeyLogin(ctx, meta("10.0.0.6"), ceremony2, []byte(evil)); !errors.Is(err, identity.ErrPasskeyFailed) {
		t.Fatalf("evil assertion: %v", err)
	}
	good := virtualwebauthn.CreateAssertionResponse(rp, dev.auth, dev.cred, *ass2)
	if _, err := s.FinishPasskeyLogin(ctx, meta("10.0.0.6"), ceremony2, []byte(good)); !errors.Is(err, identity.ErrCeremonyExpired) {
		t.Fatalf("ceremony reusable after failure: %v", err)
	}

	// Registration needs a recent sign-in.
	_, _ = d.Owner.Exec(ctx, `UPDATE sessions SET recent_auth_at = now() - interval '11 minutes'`)
	stale, _ := s.Authenticate(ctx, admin.Secret)
	if _, _, err := s.BeginPasskeyRegistration(ctx, stale); !errors.Is(err, identity.ErrRecentAuthRequired) {
		t.Fatalf("stale session registration: %v", err)
	}
	// Disabled accounts cannot sign in with a passkey.
	_, _ = d.Owner.Exec(ctx, `UPDATE users SET status = 'disabled'`)
	if _, _, _, err := login(t, s, dev, rp); !errors.Is(err, identity.ErrPasskeyFailed) {
		t.Fatalf("disabled user passkey login: %v", err)
	}
}

func TestPasskeysRequireSecureContext(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	base, _ := url.Parse("http://192.168.1.20:8080")
	s := identity.New(d.App, identity.WithWebAuthn(base))
	if _, _, err := s.BeginPasskeyLogin(context.Background(), meta("10.0.0.1")); !errors.Is(err, identity.ErrPasskeyUnavailable) {
		t.Fatalf("plain-HTTP LAN passkeys must be unavailable: %v", err)
	}
}

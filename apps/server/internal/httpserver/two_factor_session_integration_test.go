//go:build integration

package httpserver_test

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"schoty/internal/db/dbtest"
	"schoty/internal/httpserver"
	"schoty/internal/realtime"

	"github.com/descope/virtualwebauthn"
)

// passkeySignIn registers a discoverable passkey for c's account (userID) and returns a
// function that signs in with it in a new session.
func passkeySignIn(t *testing.T, d *dbtest.DB, c *client, userID string) func() *client {
	t.Helper()
	var handle []byte
	if err := d.Owner.QueryRow(t.Context(), `SELECT webauthn_handle FROM users WHERE id = $1`, userID).Scan(&handle); err != nil {
		t.Fatal(err)
	}
	rp := virtualwebauthn.RelyingParty{ID: "schoty.test", Name: "Schoty", Origin: origin}
	dev := virtualwebauthn.NewAuthenticatorWithOptions(virtualwebauthn.AuthenticatorOptions{UserHandle: handle})
	cred := virtualwebauthn.NewCredential(virtualwebauthn.KeyTypeEC2)
	out, _ := workspaceRequest(t, c, 200, "POST", "/api/v4/me/passkeys/options", nil, sameOrigin)
	opts, _ := json.Marshal(out["options"])
	att, err := virtualwebauthn.ParseAttestationOptions(string(opts))
	if err != nil {
		t.Fatal(err)
	}
	reg := `{"ceremony":"` + out["ceremony"].(string) + `","name":"Key","credential":` + virtualwebauthn.CreateAttestationResponse(rp, dev, cred, *att) + `}`
	if code, body, _ := c.do("POST", "/api/v4/me/passkeys", reg, sameOrigin); code != 201 {
		t.Fatalf("register passkey: %d %v", code, body)
	}
	dev.AddCredential(cred)
	return func() *client {
		t.Helper()
		anon := &client{t: t, srv: c.srv}
		out, _ := workspaceRequest(t, anon, 200, "POST", "/api/v4/auth/passkey/options", nil, sameOrigin)
		opts, _ := json.Marshal(out["options"])
		ass, err := virtualwebauthn.ParseAssertionOptions(string(opts))
		if err != nil {
			t.Fatal(err)
		}
		login := `{"ceremony":"` + out["ceremony"].(string) + `","credential":` + virtualwebauthn.CreateAssertionResponse(rp, dev, cred, *ass) + `}`
		code, body, res := anon.do("POST", "/api/v4/auth/passkey", login, sameOrigin)
		if code != 200 {
			t.Fatalf("passkey sign-in: %d %v", code, body)
		}
		anon.cookie = strings.SplitN(res.Header.Get("Set-Cookie"), ";", 2)[0]
		return anon
	}
}

// loginWithCode signs email in with the password, then completes the second step with body
// ({"code": …} or {"recoveryCode": …}).
func loginWithCode(t *testing.T, srv *client, email string, body map[string]string) *client {
	t.Helper()
	c := loginAs(t, srv, email)
	code, out, res := c.do("POST", "/api/v4/auth/totp/verify", mustJSON(t, body), sameOrigin)
	if code != 200 {
		t.Fatalf("second step for %s: %d %v", email, code, out)
	}
	c.cookie = strings.SplitN(res.Header.Get("Set-Cookie"), ";", 2)[0]
	return c
}

// ID-1 (ADR 0066): the policy counts how a session signed in, not only what the account has
// enrolled. A passkey-only account signed in with the password alone is refused everywhere
// the policy applies, cannot add a factor to get around it, and neither can a native token or
// an instance admin's password reset; a passkey sign-in or a completed TOTP or recovery code
// step is admitted.
func TestTwoFactorPolicyCountsHowSessionsSignedIn(t *testing.T) {
	t.Parallel()
	hub := realtime.NewHub(time.Minute)
	go hub.Run(t.Context())
	d, owner, a, _, _ := bootServer(t, httpserver.Deps{Hub: hub, EventHeartbeat: time.Minute})
	member, memberID := registerWorkspaceMember(t, owner, a, "member@example.test", "member")
	totpUser, totpID := registerWorkspaceMember(t, owner, a, "totp@example.test", "member")
	eng := createProjectFixture(t, owner, a, "eng", "ENG", "Engineering")
	grantFixture(t, owner, eng, memberID, "contributor")
	grantFixture(t, owner, eng, totpID, "contributor")
	_, issuePath := createGraphIssue(t, owner, a, eng, "Policy", nil)

	enrollTOTP(t, owner)
	// A first factor enrolled in a password session gives that session its second factor, so
	// enrolling still restores access without signing in again (ADR 0057).
	signInWithPasskey := passkeySignIn(t, d, member, memberID)
	secret := enrollTOTP(t, totpUser)
	setTwoFactor(t, owner, a, true, 200)
	issueRequest(t, member, 200, "GET", issuePath, nil, "", "")
	issueRequest(t, totpUser, 200, "GET", issuePath, nil, "", "")

	// Password alone on a passkey-only account: refused on workspace routes and the stream,
	// and told what to do.
	password := loginAs(t, owner, "member@example.test")
	if workspace, _ := workspaceRequest(t, password, 200, "GET", a, nil, nil); workspace["requireTwoFactor"] != true || workspace["callerCompliant"] != false {
		t.Fatalf("workspace read without a second factor: %v", workspace)
	}
	if out, _ := issueRequest(t, password, 403, "GET", issuePath, nil, "", ""); out["code"] != "two_factor_required" ||
		!strings.Contains(out["title"].(string), "sign in again with your passkey") {
		t.Fatalf("refusal: %v", out)
	}
	wantTwoFactorRequired(t, password, "GET", a+"/issues")
	refused := openStream(t, password, "")
	refused.send(map[string]any{"type": "subscribe", "workspace": leafID(a)})
	if m := refused.next("permission_revoked"); m["code"] != "two_factor_required" {
		t.Fatalf("stream without a second factor: %v", m)
	}
	// It cannot add a factor to the account and then sign in with it.
	for _, path := range []string{"/api/v4/me/totp", "/api/v4/me/passkeys/options"} {
		if code, out, _ := password.do("POST", path, "", sameOrigin); code != 403 || out["code"] != "second_factor_required" {
			t.Fatalf("adding a factor from a password session (%s): %d %v", path, code, out)
		}
	}
	if count(t, d, `SELECT count(*) FROM totp_factors WHERE user_id = $1`, memberID) != 0 {
		t.Fatal("a factor was started from a password session")
	}
	// Nor remove the passkey and then enroll its own factor as the account's first (review R-1).
	keys, _ := workspaceRequest(t, password, 200, "GET", "/api/v4/me/passkeys", nil, nil)
	keyPath := "/api/v4/me/passkeys/" + keys["items"].([]any)[0].(map[string]any)["id"].(string)
	if code, out, _ := password.do("DELETE", keyPath, "", sameOrigin); code != 403 || out["code"] != "second_factor_required" {
		t.Fatalf("removing the passkey from a password session: %d %v", code, out)
	}
	if code, out, _ := password.do("POST", "/api/v4/me/totp", "", sameOrigin); code != 403 || out["code"] != "second_factor_required" {
		t.Fatalf("enrolling after the refused removal: %d %v", code, out)
	}
	if count(t, d, `SELECT count(*) FROM passkey_credentials WHERE user_id = $1`, memberID) != 1 {
		t.Fatal("the passkey was removed from a password session")
	}
	// Nor can a native token minted from that session.
	wantTwoFactorRequired(t, nativeAccessToken(t, password), "GET", issuePath)

	// A passkey sign-in, and a native token minted from it, are admitted.
	viaPasskey := signInWithPasskey()
	if workspace, _ := workspaceRequest(t, viaPasskey, 200, "GET", a, nil, nil); workspace["callerCompliant"] != true {
		t.Fatalf("workspace read after a passkey sign-in: %v", workspace)
	}
	issueRequest(t, viaPasskey, 200, "GET", issuePath, nil, "", "")
	issueRequest(t, nativeAccessToken(t, viaPasskey), 200, "GET", issuePath, nil, "", "")
	openStream(t, viaPasskey, a)
	// That session may add another factor.
	workspaceRequest(t, viaPasskey, 201, "POST", "/api/v4/me/totp", nil, sameOrigin)
	workspaceRequest(t, viaPasskey, 204, "DELETE", "/api/v4/me/totp", nil, sameOrigin)

	// TOTP: the pending session is refused; after the code, admitted.
	if _, err := d.Owner.Exec(t.Context(), `UPDATE totp_factors SET last_used_step = 0 WHERE user_id = $1`, totpID); err != nil {
		t.Fatal(err)
	}
	pending := loginAs(t, owner, "totp@example.test")
	if code, out, _ := pending.do("GET", issuePath, "", nil); code != 401 || out["code"] != "mfa_required" {
		t.Fatalf("pending session: %d %v", code, out)
	}
	issueRequest(t, loginWithCode(t, owner, "totp@example.test", map[string]string{"code": totpNow(secret)}), 200, "GET", issuePath, nil, "", "")

	// An instance admin's password reset (ID-8) cannot satisfy the policy for the passkey-only
	// account: the new password signs in without a second factor.
	reset, _ := workspaceRequest(t, owner, 201, "POST", "/api/v4/admin/users/"+memberID+"/password-reset", nil, sameOrigin)
	anon := &client{t: t, srv: owner.srv}
	workspaceRequest(t, anon, 204, "POST", "/api/v4/auth/password-reset", map[string]string{"token": reset["token"].(string), "password": workspaceFixturePassword}, sameOrigin)
	afterReset := loginAs(t, owner, "member@example.test")
	wantTwoFactorRequired(t, afterReset, "GET", issuePath)
	if code, out, _ := afterReset.do("DELETE", keyPath, "", sameOrigin); code != 403 || out["code"] != "second_factor_required" {
		t.Fatalf("removing the passkey after a reset: %d %v", code, out)
	}
	issueRequest(t, signInWithPasskey(), 200, "GET", issuePath, nil, "", "")

	// A TOTP account's session without a second factor (one from before the upgrade) cannot
	// disable TOTP and then register a passkey as the first factor.
	if _, err := d.Owner.Exec(t.Context(), `UPDATE sessions SET second_factor = false WHERE user_id = $1`, totpID); err != nil {
		t.Fatal(err)
	}
	if code, out, _ := totpUser.do("DELETE", "/api/v4/me/totp", "", sameOrigin); code != 403 || out["code"] != "second_factor_required" {
		t.Fatalf("disabling TOTP without a second factor: %d %v", code, out)
	}
	if code, out, _ := totpUser.do("POST", "/api/v4/me/passkeys/options", "", sameOrigin); code != 403 || out["code"] != "second_factor_required" {
		t.Fatalf("registering a passkey without a second factor: %d %v", code, out)
	}
	if count(t, d, `SELECT count(*) FROM totp_factors WHERE user_id = $1 AND confirmed_at IS NOT NULL`, totpID) != 1 {
		t.Fatal("TOTP was disabled without a second factor")
	}

	// Turning the policy on needs an owner whose session signed in with a second factor.
	setTwoFactor(t, owner, a, false, 200)
	if _, err := d.Owner.Exec(t.Context(), `UPDATE workspace_memberships SET role = 'owner' WHERE user_id = $1`, memberID); err != nil {
		t.Fatal(err)
	}
	ownerByPassword := loginAs(t, owner, "member@example.test")
	if out := setTwoFactor(t, ownerByPassword, a, true, 422); out["code"] != "two_factor_not_enrolled" {
		t.Fatalf("owner without a second-factor sign-in: %v", out)
	}
}

// AZ-3: a person the policy has just refused cannot join presence before the next delivery
// pass notices.
func TestTwoFactorPolicyRefusesPresence(t *testing.T) {
	t.Parallel()
	hub := realtime.NewHub(time.Minute)
	go hub.Run(t.Context())
	d, owner, a, _, _ := bootServer(t, httpserver.Deps{Hub: hub, EventHeartbeat: time.Minute})
	member, memberID := registerWorkspaceMember(t, owner, a, "member@example.test", "member")
	eng := createProjectFixture(t, owner, a, "eng", "ENG", "Engineering")
	grantFixture(t, owner, eng, memberID, "contributor")
	issue, _ := createGraphIssue(t, owner, a, eng, "Presence", nil)
	enrollTOTP(t, owner)
	enrollTOTP(t, member)
	setTwoFactor(t, owner, a, true, 200)
	live := openStream(t, member, a)
	// Removing the factor writes no workspace event, so nothing wakes the stream.
	if _, err := d.Owner.Exec(t.Context(), `DELETE FROM totp_factors WHERE user_id = $1`, memberID); err != nil {
		t.Fatal(err)
	}
	live.send(map[string]any{"type": "presence", "issueId": issue["id"]})
	if m := live.next("permission_revoked", "presence"); m["type"] != "permission_revoked" || m["code"] != "two_factor_required" {
		t.Fatalf("presence after refusal: %v", m)
	}
}

// AZ-1: a public board stops when its publisher is refused by the policy.
func TestPublicBoardStopsWhenPublisherIsRefused(t *testing.T) {
	t.Parallel()
	_, owner, a, _, _ := bootServer(t, httpserver.Deps{PublicBoards: true})
	admin, _ := registerWorkspaceMember(t, owner, a, "admin@example.test", "admin")
	eng := createProjectFixture(t, owner, a, "eng", "ENG", "Engineering")
	issue, _ := createGraphIssue(t, owner, a, eng, "Public", nil)
	workspaceRequest(t, owner, 200, "PATCH", a, map[string]string{"name": "Primary", "publicBoards": "admins"}, workspacePrecondition(workspaceVersion(t, owner, a)))
	created, _ := issueRequest(t, admin, 201, "POST", eng+"/publications", fieldObject{"name": "Roadmap", "layout": "list", "fields": []string{},
		"issueIds": []string{issue["id"].(string)}}, "", "")
	board := "/api/v4/public/boards/" + strings.TrimPrefix(created["url"].(string), origin+"/p/")
	if code, _, _, _ := publicGet(t, owner.srv, board, "198.51.100.1", ""); code != 200 {
		t.Fatalf("live board: %d", code)
	}
	enrollTOTP(t, owner)
	setTwoFactor(t, owner, a, true, 200)
	if code, _, _, _ := publicGet(t, owner.srv, board, "198.51.100.1", ""); code != 404 {
		t.Fatalf("board of a refused publisher: %d", code)
	}
	enrollTOTP(t, admin)
	if code, _, _, _ := publicGet(t, owner.srv, board, "198.51.100.1", ""); code != 200 {
		t.Fatalf("board after the publisher enrolled: %d", code)
	}
}

// A02-6 (ADR 0098): an instance administrator whose account has a second factor cannot
// reset their own second factor or set their own password from a session that signed in
// without it; a stolen password alone could otherwise replace the factor. Other people's
// accounts and second-factor sessions are unaffected.
func TestAdminSelfFactorChangeNeedsSecondFactor(t *testing.T) {
	t.Parallel()
	d, owner, a, _, _ := bootServer(t, httpserver.Deps{})
	admin, adminID := registerWorkspaceMember(t, owner, a, "second-admin@example.test", "member")
	_, memberID := registerWorkspaceMember(t, owner, a, "member@example.test", "member")
	if _, err := d.Owner.Exec(t.Context(), `UPDATE users SET is_instance_admin = true WHERE id = $1`, adminID); err != nil {
		t.Fatal(err)
	}
	signInWithPasskey := passkeySignIn(t, d, admin, adminID)
	self := "/api/v4/admin/users/" + adminID
	password := loginAs(t, owner, "second-admin@example.test")
	for _, call := range []struct{ method, path, body string }{
		{"DELETE", self + "/two-factor", ""},
		{"PUT", self + "/password", `{"password":"a-new-password-1234"}`},
	} {
		if code, out, _ := password.do(call.method, call.path, call.body, sameOrigin); code != 403 || out["code"] != "second_factor_required" {
			t.Fatalf("%s %s from a password session: %d %v", call.method, call.path, code, out)
		}
	}
	if count(t, d, `SELECT count(*) FROM passkey_credentials WHERE user_id = $1`, adminID) != 1 {
		t.Fatal("the administrator's passkey was removed from a password session")
	}
	// Another person's account: unchanged.
	workspaceRequest(t, password, 204, "DELETE", "/api/v4/admin/users/"+memberID+"/two-factor", nil, sameOrigin)
	// A session that signed in with the passkey may reset its own factor; without a factor, a
	// password session may then set its own password.
	workspaceRequest(t, signInWithPasskey(), 204, "DELETE", self+"/two-factor", nil, sameOrigin)
	// The reset ended the administrator's other sessions, the password one included (ADR 0120); a new one sets the password.
	workspaceRequest(t, password, 401, "GET", "/api/v4/me", nil, nil)
	workspaceRequest(t, loginAs(t, owner, "second-admin@example.test"), 204, "PUT", self+"/password", map[string]string{"password": "a-new-password-1234"}, sameOrigin)
}

//go:build integration

package httpserver_test

import (
	"testing"
)

// Security review (2026-12-02): admin account actions need a recent sign-in, and a
// password reset ends every other way back into the account.
func TestAdminActionsAndResetHardening(t *testing.T) {
	d, owner, org, _, _ := bootMembershipServer(t)
	_, memberID := registerOrgMember(t, owner, org, "target@example.com", "member")

	// An old admin session cannot issue resets or instance invites.
	if _, err := d.Owner.Exec(t.Context(), `UPDATE sessions SET recent_auth_at = now() - interval '1 hour'`); err != nil {
		t.Fatal(err)
	}
	if out, _ := orgRequest(t, owner, 403, "POST", "/api/v1/admin/users/"+memberID+"/password-reset", nil, sameOrigin); out["code"] != "recent_auth_required" {
		t.Fatalf("reset without recent auth: %v", out)
	}
	if out, _ := orgRequest(t, owner, 403, "POST", "/api/v1/admin/invites", map[string]string{"email": "new@example.com"}, sameOrigin); out["code"] != "recent_auth_required" {
		t.Fatalf("invite without recent auth: %v", out)
	}
	orgRequest(t, owner, 204, "POST", "/api/v1/auth/reauthenticate", map[string]string{"password": orgFixturePassword}, sameOrigin)

	// Two reset links; using one voids the other, pending native codes, and the SSO link.
	first, _ := orgRequest(t, owner, 201, "POST", "/api/v1/admin/users/"+memberID+"/password-reset", nil, sameOrigin)
	second, _ := orgRequest(t, owner, 201, "POST", "/api/v1/admin/users/"+memberID+"/password-reset", nil, sameOrigin)
	if _, err := d.Owner.Exec(t.Context(), `INSERT INTO oidc_identities (issuer, subject, user_id) VALUES ('https://idp.example', 'attacker', $1)`, memberID); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Owner.Exec(t.Context(), `INSERT INTO oidc_identities (issuer, subject, user_id) VALUES ('https://idp.example', 'second', $1)`, memberID); err == nil {
		t.Fatal("a second single sign-on link was accepted for one account")
	}
	anon := &client{t: t, srv: owner.srv}
	orgRequest(t, anon, 204, "POST", "/api/v1/auth/password-reset", map[string]string{"token": first["token"].(string), "password": "a brand new long password"}, sameOrigin)
	orgRequest(t, anon, 400, "POST", "/api/v1/auth/password-reset", map[string]string{"token": second["token"].(string), "password": "attacker chosen password"}, sameOrigin)
	var links int
	if err := d.Owner.QueryRow(t.Context(), `SELECT count(*) FROM oidc_identities WHERE user_id = $1`, memberID).Scan(&links); err != nil || links != 0 {
		t.Fatalf("SSO links after reset: %d %v", links, err)
	}
}

// Users see and remove their own single sign-on link; unlinking needs a recent sign-in.
func TestSSOLinkVisibleAndRemovable(t *testing.T) {
	d, owner, _, _, ownerID := bootMembershipServer(t)
	if out, _ := orgRequest(t, owner, 200, "GET", "/api/v1/me/sso", nil, nil); out["linked"] != false {
		t.Fatalf("initial: %v", out)
	}
	if _, err := d.Owner.Exec(t.Context(), `INSERT INTO oidc_identities (issuer, subject, user_id) VALUES ('https://idp.example', 'me', $1)`, ownerID); err != nil {
		t.Fatal(err)
	}
	if out, _ := orgRequest(t, owner, 200, "GET", "/api/v1/me/sso", nil, nil); out["linked"] != true || out["issuer"] != "https://idp.example" {
		t.Fatalf("linked: %v", out)
	}
	if _, err := d.Owner.Exec(t.Context(), `UPDATE sessions SET recent_auth_at = now() - interval '1 hour'`); err != nil {
		t.Fatal(err)
	}
	orgRequest(t, owner, 403, "DELETE", "/api/v1/me/sso", nil, sameOrigin)
	orgRequest(t, owner, 204, "POST", "/api/v1/auth/reauthenticate", map[string]string{"password": orgFixturePassword}, sameOrigin)
	orgRequest(t, owner, 204, "DELETE", "/api/v1/me/sso", nil, sameOrigin)
	orgRequest(t, owner, 404, "DELETE", "/api/v1/me/sso", nil, sameOrigin)
	var audits int
	if err := d.Owner.QueryRow(t.Context(), `SELECT count(*) FROM audit_events WHERE action = 'auth.oidc_unlinked'`).Scan(&audits); err != nil || audits != 1 {
		t.Fatalf("unlink audit: %d %v", audits, err)
	}
}

// A guest without any project grant does not see organization label names.
func TestGuestWithoutProjectsSeesNoOrgLabels(t *testing.T) {
	_, owner, org, _, _ := bootMembershipServer(t)
	issueRequest(t, owner, 201, "POST", org+"/labels", map[string]string{"name": "Acquisition-target"}, "", "")
	guest, _ := registerOrgMember(t, owner, org, "guest@example.com", "guest")
	if out, _ := issueRequest(t, guest, 200, "GET", org+"/labels", nil, "", ""); len(out["items"].([]any)) != 0 {
		t.Fatalf("guest saw org labels: %v", out["items"])
	}
	if out, _ := issueRequest(t, owner, 200, "GET", org+"/labels", nil, "", ""); len(out["items"].([]any)) != 1 {
		t.Fatalf("owner labels: %v", out["items"])
	}
}

//go:build integration

package httpserver_test

import (
	"crypto/hmac"
	"crypto/sha1"
	"encoding/base32"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"schoty/internal/httpserver"
	"schoty/internal/identity"
	"schoty/internal/realtime"

	"github.com/descope/virtualwebauthn"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

// enrollTOTP sets up an authenticator for c through the API (RFC 6238, SHA-1, 6 digits).
func enrollTOTP(t *testing.T, c *client) {
	t.Helper()
	out, _ := orgRequest(t, c, 201, "POST", "/api/v1/me/totp", nil, sameOrigin)
	secret, err := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(out["secret"].(string))
	if err != nil {
		t.Fatal(err)
	}
	var msg [8]byte
	binary.BigEndian.PutUint64(msg[:], uint64(time.Now().Unix()/30))
	m := hmac.New(sha1.New, secret)
	m.Write(msg[:])
	sum := m.Sum(nil)
	off := sum[len(sum)-1] & 0x0f
	code := fmt.Sprintf("%06d", (binary.BigEndian.Uint32(sum[off:off+4])&0x7fffffff)%1_000_000)
	orgRequest(t, c, 200, "POST", "/api/v1/me/totp/confirm", map[string]string{"code": code}, sameOrigin)
}

// registerPasskey registers a virtual authenticator's passkey for c through the API.
func registerPasskey(t *testing.T, c *client) {
	t.Helper()
	out, _ := orgRequest(t, c, 200, "POST", "/api/v1/me/passkeys/options", nil, sameOrigin)
	opts, _ := json.Marshal(out["options"])
	att, err := virtualwebauthn.ParseAttestationOptions(string(opts))
	if err != nil {
		t.Fatal(err)
	}
	rp := virtualwebauthn.RelyingParty{ID: "schoty.test", Name: "Schoty", Origin: origin}
	dev := virtualwebauthn.NewAuthenticatorWithOptions(virtualwebauthn.AuthenticatorOptions{})
	cred := virtualwebauthn.NewCredential(virtualwebauthn.KeyTypeEC2)
	reg := `{"ceremony":"` + out["ceremony"].(string) + `","name":"Key","credential":` + virtualwebauthn.CreateAttestationResponse(rp, dev, cred, *att) + `}`
	if code, body, _ := c.do("POST", "/api/v1/me/passkeys", reg, sameOrigin); code != 201 {
		t.Fatalf("register passkey: %d %v", code, body)
	}
}

func setTwoFactor(t *testing.T, c *client, org string, on bool, want int) map[string]any {
	t.Helper()
	cur, res := orgRequest(t, c, 200, "GET", org, nil, nil)
	body := fieldObject{"name": cur["name"], "requireTwoFactor": on}
	out, _ := issueRequest(t, c, want, "PATCH", org, body, res.Header.Get("ETag"), "")
	return out
}

func wantTwoFactorRequired(t *testing.T, c *client, method, path string) {
	t.Helper()
	if out, _ := issueRequest(t, c, 403, method, path, nil, "", ""); out["code"] != "two_factor_required" {
		t.Fatalf("%s %s: %v", method, path, out)
	}
}

func TestOrganizationTwoFactorPolicy(t *testing.T) {
	hub := realtime.NewHub(time.Minute)
	go hub.Run(t.Context())
	recv := startReceiver(t)
	cfg := pluginConfig(recv, "127.0.0.1")
	d, owner, a, b, ownerID := bootServer(t, httpserver.Deps{Hub: hub, EventHeartbeat: 300 * time.Millisecond, Plugins: cfg})
	admin, _ := registerOrgMember(t, owner, a, "admin@example.test", "admin")
	member, memberID := registerOrgMember(t, owner, a, "member@example.test", "member")
	guest, guestID := registerOrgMember(t, owner, a, "guest@example.test", "guest")
	// The member also belongs to organization b.
	token, _ := issueOrgInvite(t, owner, b, "member@example.test", "member")
	orgRequest(t, member, 201, "POST", b+"/invites/redeem", map[string]string{"token": token}, sameOrigin)
	team := createTeamFixture(t, owner, a, "eng", "Engineering")
	eng := createProjectFixture(t, owner, a, team, "eng", "ENG", "Engineering")
	putTeamFixture(t, owner, a, team, memberID, "member")
	grantFixture(t, owner, eng, "userId", guestID, "viewer")
	_, issuePath := createGraphIssue(t, owner, a, eng, "Policy", nil)
	issues := a + "/issues"

	personal, _ := issueRequest(t, member, 201, "POST", a+"/me/api-tokens", fieldObject{"name": "laptop", "scopes": []string{"issues:read", "mcp"}}, "", "")
	memberToken := &client{t: t, srv: owner.srv, bearer: personal["secret"].(string)}
	_, botToken := agentToken(t, owner, a, "bot", []string{"issues:read"}, eng)
	installed, _ := issueRequest(t, owner, 201, "POST", a+"/plugins", fieldObject{"manifest": testManifest(recv.URL+"/hook", []string{"issues:read"}, []string{"issue.created"}),
		"scopes": []string{"issues:read"}, "events": []string{"issue.created"}, "projects": []string{leafID(eng)}, "grant": "viewer", "config": fieldObject{"greeting": "hi"}}, "", "")
	pluginToken := &client{t: t, srv: owner.srv, bearer: installed["token"].(string)}

	if org, _ := orgRequest(t, owner, 200, "GET", a, nil, nil); org["requireTwoFactor"] != false || org["callerCompliant"] != false {
		t.Fatalf("default: %v", org)
	}
	// Turning it on: owner only, recent authentication, the owner must have two factors.
	if out := setTwoFactor(t, owner, a, true, 422); out["code"] != "two_factor_not_enrolled" {
		t.Fatalf("owner without factors: %v", out)
	}
	enrollTOTP(t, admin)
	if out := setTwoFactor(t, admin, a, true, 403); out["code"] != "forbidden" {
		t.Fatalf("admin: %v", out)
	}
	enrollTOTP(t, owner)
	if _, err := d.Owner.Exec(t.Context(), `UPDATE sessions SET recent_auth_at = now() - interval '1 day' WHERE user_id = $1`, ownerID); err != nil {
		t.Fatal(err)
	}
	if out := setTwoFactor(t, owner, a, true, 403); out["code"] != "recent_auth_required" {
		t.Fatalf("stale session: %v", out)
	}
	orgRequest(t, owner, 204, "POST", "/api/v1/auth/reauthenticate", map[string]string{"password": orgFixturePassword}, sameOrigin)
	if count(t, d, `SELECT count(*) FROM audit_events WHERE action = 'organization.two_factor_policy_changed'`) != 0 {
		t.Fatal("refused changes were audited")
	}

	live := openStream(t, member, a)
	if out := setTwoFactor(t, owner, a, true, 200); out["requireTwoFactor"] != true || out["callerCompliant"] != true {
		t.Fatalf("on: %v", out)
	}
	if count(t, d, `SELECT count(*) FROM audit_events WHERE action = 'organization.two_factor_policy_changed' AND actor_user_id = $1
		AND org_id = $2 AND details->>'requireTwoFactor' = 'true'`, ownerID, leafID(a)) != 1 {
		t.Fatal("turning on not audited")
	}
	// The open subscription ends; a new one is refused.
	if m := live.next("permission_revoked"); m["code"] != "two_factor_required" {
		t.Fatalf("open stream: %v", m)
	}
	refused := openStream(t, member, "")
	refused.send(map[string]any{"type": "subscribe", "org": leafID(a)})
	if m := refused.next("permission_revoked"); m["code"] != "two_factor_required" {
		t.Fatalf("new stream: %v", m)
	}

	// Non-compliant people: the organization read and account security only.
	for _, c := range []*client{member, guest} {
		if org, _ := orgRequest(t, c, 200, "GET", a, nil, nil); org["requireTwoFactor"] != true || org["callerCompliant"] != false {
			t.Fatalf("read organization: %v", org)
		}
		wantTwoFactorRequired(t, c, "GET", issues)
		wantTwoFactorRequired(t, c, "GET", issuePath)
		wantTwoFactorRequired(t, c, "GET", a+"/search?q=Policy")
		wantTwoFactorRequired(t, c, "GET", a+"/views")
		wantTwoFactorRequired(t, c, "GET", issuePath+"/attachments")
		wantTwoFactorRequired(t, c, "GET", a+"/export")
		orgRequest(t, c, 200, "GET", "/api/v1/me/totp", nil, nil)
		orgRequest(t, c, 200, "GET", "/api/v1/me/passkeys", nil, nil)
	}
	wantTwoFactorRequired(t, member, "POST", issuePath+"/comments")
	wantTwoFactorRequired(t, memberToken, "GET", issuePath)
	if res := mcpPost(t, owner.srv, personal["secret"].(string), nil); res.StatusCode != 403 {
		t.Fatalf("mcp with a non-compliant person's token: %d", res.StatusCode)
	}
	// Compliant people, service identities, plugins and other organizations are unaffected.
	issueRequest(t, owner, 200, "GET", issuePath, nil, "", "")
	issueRequest(t, admin, 200, "GET", issuePath, nil, "", "")
	issueRequest(t, botToken, 200, "GET", issuePath, nil, "", "")
	issueRequest(t, pluginToken, 200, "GET", issuePath, nil, "", "")
	issueRequest(t, pluginToken, 200, "GET", a+"/plugins/self", nil, "", "")
	issueRequest(t, member, 200, "GET", b+"/issues", nil, "", "")
	// Non-members still get 404, not the policy.
	outsider, _ := registerOrgMember(t, owner, b, "outsider@example.test", "member")
	issueRequest(t, outsider, 404, "GET", issues, nil, "", "")

	// Enrolling restores access in the same session, token and stream.
	enrollTOTP(t, member)
	issueRequest(t, member, 200, "GET", issuePath, nil, "", "")
	issueRequest(t, memberToken, 200, "GET", issuePath, nil, "", "")
	if res := mcpPost(t, owner.srv, personal["secret"].(string), nil); res.StatusCode != 200 {
		t.Fatalf("mcp after enrolling: %d", res.StatusCode)
	}
	again := openStream(t, member, a)
	registerPasskey(t, guest)
	if org, _ := orgRequest(t, guest, 200, "GET", a, nil, nil); org["callerCompliant"] != true {
		t.Fatalf("guest with passkey: %v", org)
	}
	issueRequest(t, guest, 200, "GET", issuePath, nil, "", "")

	// Removing the last factor is allowed and refuses access again, the stream included.
	orgRequest(t, member, 204, "DELETE", "/api/v1/me/totp", nil, sameOrigin)
	wantTwoFactorRequired(t, member, "GET", issuePath)
	if m := again.next("permission_revoked"); m["code"] != "two_factor_required" {
		t.Fatalf("stream after removing the factor: %v", m)
	}

	// Turning it off restores access and is audited.
	setTwoFactor(t, owner, a, false, 200)
	if count(t, d, `SELECT count(*) FROM audit_events WHERE action = 'organization.two_factor_policy_changed' AND details->>'requireTwoFactor' = 'false'`) != 1 {
		t.Fatal("turning off not audited")
	}
	issueRequest(t, member, 200, "GET", issuePath, nil, "", "")
	openStream(t, member, a)
}

// Every organization route of the generated API applies the policy: a new route cannot skip
// it. Only reading the organization and the two signed webhooks (not people) are open.
func TestTwoFactorPolicyCoversEveryOrganizationRoute(t *testing.T) {
	d, owner, a, _, _ := bootServer(t, httpserver.Deps{})
	member, _ := registerOrgMember(t, owner, a, "member@example.test", "member")
	enrollTOTP(t, owner)
	setTwoFactor(t, owner, a, true, 200)
	base, _ := url.Parse(origin)
	routes := httpserver.New(httpserver.Deps{Log: slog.New(slog.DiscardHandler), Pool: d.App, Identity: identity.New(d.App), Sec: httpserver.Security{BaseURL: base}}).(chi.Routes)
	open := map[string]bool{
		"GET /api/v1/orgs/{org}": true,
		"POST /api/v1/orgs/{org}/git/connections/{connection}/webhook": true,
		"POST /api/v1/orgs/{org}/automations/{rule}/webhook":           true,
	}
	param := strings.NewReplacer("{org}", leafID(a))
	checked := 0
	err := chi.Walk(routes, func(method, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		if !strings.HasPrefix(route, "/api/v1/orgs/{org}") || open[method+" "+route] {
			return nil
		}
		path := param.Replace(route)
		for strings.Contains(path, "{") {
			i, j := strings.Index(path, "{"), strings.Index(path, "}")
			path = path[:i] + uuid.NewString() + path[j+1:]
		}
		code, body, _ := member.do(method, path, "{}", map[string]string{"Origin": origin, "If-Match": `"1"`, "Idempotency-Key": uuid.NewString()})
		if code != 403 || body["code"] != "two_factor_required" {
			t.Errorf("%s %s: %d %v", method, route, code, body["code"])
		}
		checked++
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("%d organization routes checked", checked)
	if checked < 150 {
		t.Fatalf("only %d organization routes found", checked)
	}
	issueRequest(t, owner, 200, "GET", a+"/issues", nil, "", "")
}

//go:build integration

package httpserver_test

import (
	"crypto/hmac"
	"crypto/sha1"
	"crypto/sha256"
	"encoding/base32"
	"encoding/base64"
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
	"schoty/internal/mail"
	"schoty/internal/mail/mailtest"
	"schoty/internal/realtime"
	"schoty/internal/tenancy"

	"github.com/descope/virtualwebauthn"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

// enrollTOTP sets up an authenticator for c through the API (RFC 6238, SHA-1, 6 digits) and
// returns its secret.
func enrollTOTP(t *testing.T, c *client) []byte {
	t.Helper()
	out, _ := workspaceRequest(t, c, 201, "POST", "/api/v2/me/totp", nil, sameOrigin)
	secret, err := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(out["secret"].(string))
	if err != nil {
		t.Fatal(err)
	}
	workspaceRequest(t, c, 200, "POST", "/api/v2/me/totp/confirm", map[string]string{"code": totpNow(secret)}, sameOrigin)
	return secret
}

func totpNow(secret []byte) string {
	var msg [8]byte
	binary.BigEndian.PutUint64(msg[:], uint64(time.Now().Unix()/30))
	m := hmac.New(sha1.New, secret)
	m.Write(msg[:])
	sum := m.Sum(nil)
	off := sum[len(sum)-1] & 0x0f
	return fmt.Sprintf("%06d", (binary.BigEndian.Uint32(sum[off:off+4])&0x7fffffff)%1_000_000)
}

// registerPasskey registers a virtual authenticator's passkey for c through the API.
func registerPasskey(t *testing.T, c *client) {
	t.Helper()
	out, _ := workspaceRequest(t, c, 200, "POST", "/api/v2/me/passkeys/options", nil, sameOrigin)
	opts, _ := json.Marshal(out["options"])
	att, err := virtualwebauthn.ParseAttestationOptions(string(opts))
	if err != nil {
		t.Fatal(err)
	}
	rp := virtualwebauthn.RelyingParty{ID: "schoty.test", Name: "Schoty", Origin: origin}
	dev := virtualwebauthn.NewAuthenticatorWithOptions(virtualwebauthn.AuthenticatorOptions{})
	cred := virtualwebauthn.NewCredential(virtualwebauthn.KeyTypeEC2)
	reg := `{"ceremony":"` + out["ceremony"].(string) + `","name":"Key","credential":` + virtualwebauthn.CreateAttestationResponse(rp, dev, cred, *att) + `}`
	if code, body, _ := c.do("POST", "/api/v2/me/passkeys", reg, sameOrigin); code != 201 {
		t.Fatalf("register passkey: %d %v", code, body)
	}
}

// nativeAccessToken signs c's account into the iOS client (PKCE) and returns a bearer client.
func nativeAccessToken(t *testing.T, c *client) *client {
	t.Helper()
	verifier := strings.Repeat("w", 64)
	sum := sha256.Sum256([]byte(verifier))
	approval := fieldObject{"clientId": "schoty-ios", "redirectUri": "schoty://auth/callback", "codeChallenge": base64.RawURLEncoding.EncodeToString(sum[:]),
		"codeChallengeMethod": "S256", "state": "state-0123456789abcdef"}
	out, _ := issueRequest(t, c, 200, "POST", "/api/v2/auth/authorize", approval, "", "")
	loc, _ := url.Parse(fmt.Sprint(out["redirectTo"]))
	tokens, _ := issueRequest(t, &client{t: t, srv: c.srv}, 200, "POST", "/api/v2/auth/token", fieldObject{"grantType": "authorization_code", "code": loc.Query().Get("code"),
		"codeVerifier": verifier, "clientId": "schoty-ios", "redirectUri": "schoty://auth/callback", "deviceName": "iPhone"}, "", "")
	return &client{t: t, srv: c.srv, bearer: tokens["accessToken"].(string)}
}

func setTwoFactor(t *testing.T, c *client, workspace string, on bool, want int) map[string]any {
	t.Helper()
	cur, res := workspaceRequest(t, c, 200, "GET", workspace, nil, nil)
	body := fieldObject{"name": cur["name"], "requireTwoFactor": on}
	out, _ := issueRequest(t, c, want, "PATCH", workspace, body, res.Header.Get("ETag"), "")
	return out
}

func wantTwoFactorRequired(t *testing.T, c *client, method, path string) {
	t.Helper()
	if out, _ := issueRequest(t, c, 403, method, path, nil, "", ""); out["code"] != "two_factor_required" {
		t.Fatalf("%s %s: %v", method, path, out)
	}
}

func TestWorkspaceTwoFactorPolicy(t *testing.T) {
	hub := realtime.NewHub(time.Minute)
	go hub.Run(t.Context())
	recv := startReceiver(t)
	cfg := pluginConfig(recv, "127.0.0.1")
	d, owner, a, b, ownerID := bootServer(t, httpserver.Deps{Hub: hub, EventHeartbeat: 300 * time.Millisecond, Plugins: cfg})
	admin, _ := registerWorkspaceMember(t, owner, a, "admin@example.test", "admin")
	member, memberID := registerWorkspaceMember(t, owner, a, "member@example.test", "member")
	guest, guestID := registerWorkspaceMember(t, owner, a, "guest@example.test", "guest")
	// The member also belongs to workspace b.
	token, _ := issueWorkspaceInvite(t, owner, b, "member@example.test", "member")
	workspaceRequest(t, member, 201, "POST", b+"/invites/redeem", map[string]string{"token": token}, sameOrigin)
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

	if workspace, _ := workspaceRequest(t, owner, 200, "GET", a, nil, nil); workspace["requireTwoFactor"] != false || workspace["callerCompliant"] != false {
		t.Fatalf("default: %v", workspace)
	}
	// Turning it on: owner only, recent authentication, the owner must have two factors;
	// an unconfirmed authenticator does not count.
	if out := setTwoFactor(t, owner, a, true, 422); out["code"] != "two_factor_not_enrolled" {
		t.Fatalf("owner without factors: %v", out)
	}
	workspaceRequest(t, owner, 201, "POST", "/api/v2/me/totp", nil, sameOrigin)
	if out := setTwoFactor(t, owner, a, true, 422); out["code"] != "two_factor_not_enrolled" {
		t.Fatalf("owner with an unconfirmed authenticator: %v", out)
	}
	enrollTOTP(t, admin)
	if out := setTwoFactor(t, admin, a, true, 403); out["code"] != "forbidden" {
		t.Fatalf("admin: %v", out)
	}
	if out := setTwoFactor(t, admin, a, false, 200); out["requireTwoFactor"] != false {
		t.Fatalf("admin sending the current value: %v", out)
	}
	enrollTOTP(t, owner)
	if _, err := d.Owner.Exec(t.Context(), `UPDATE sessions SET recent_auth_at = now() - interval '1 day' WHERE user_id = $1`, ownerID); err != nil {
		t.Fatal(err)
	}
	if out := setTwoFactor(t, owner, a, true, 403); out["code"] != "recent_auth_required" {
		t.Fatalf("stale session: %v", out)
	}
	workspaceRequest(t, owner, 204, "POST", "/api/v2/auth/reauthenticate", map[string]string{"password": workspaceFixturePassword}, sameOrigin)
	if count(t, d, `SELECT count(*) FROM audit_events WHERE action = 'workspace.two_factor_policy_changed'`) != 0 {
		t.Fatal("refused changes were audited")
	}

	native := nativeAccessToken(t, member)
	session := mcpConnect(t, owner.srv, personal["secret"].(string))
	live := openStream(t, member, a)
	if out := setTwoFactor(t, owner, a, true, 200); out["requireTwoFactor"] != true || out["callerCompliant"] != true {
		t.Fatalf("on: %v", out)
	}
	if count(t, d, `SELECT count(*) FROM audit_events WHERE action = 'workspace.two_factor_policy_changed' AND actor_user_id = $1
		AND workspace_id = $2 AND details->>'requireTwoFactor' = 'true'`, ownerID, leafID(a)) != 1 {
		t.Fatal("turning on not audited")
	}
	// The open subscription ends; a new one is refused.
	if m := live.next("permission_revoked"); m["code"] != "two_factor_required" {
		t.Fatalf("open stream: %v", m)
	}
	refused := openStream(t, member, "")
	refused.send(map[string]any{"type": "subscribe", "workspace": leafID(a)})
	if m := refused.next("permission_revoked"); m["code"] != "two_factor_required" {
		t.Fatalf("new stream: %v", m)
	}

	// Non-compliant people: the workspace read and account security only.
	for _, c := range []*client{member, guest} {
		if workspace, _ := workspaceRequest(t, c, 200, "GET", a, nil, nil); workspace["requireTwoFactor"] != true || workspace["callerCompliant"] != false {
			t.Fatalf("read workspace: %v", workspace)
		}
		wantTwoFactorRequired(t, c, "GET", issues)
		wantTwoFactorRequired(t, c, "GET", issuePath)
		wantTwoFactorRequired(t, c, "GET", a+"/search?q=Policy")
		wantTwoFactorRequired(t, c, "GET", a+"/views")
		wantTwoFactorRequired(t, c, "GET", issuePath+"/attachments")
		wantTwoFactorRequired(t, c, "GET", a+"/export")
		workspaceRequest(t, c, 200, "GET", "/api/v2/me/totp", nil, nil)
		workspaceRequest(t, c, 200, "GET", "/api/v2/me/passkeys", nil, nil)
	}
	wantTwoFactorRequired(t, member, "POST", issuePath+"/comments")
	wantTwoFactorRequired(t, memberToken, "GET", issuePath)
	wantTwoFactorRequired(t, native, "GET", issuePath)
	if res := mcpPost(t, owner.srv, personal["secret"].(string), nil); res.StatusCode != 403 {
		t.Fatalf("mcp with a non-compliant person's token: %d", res.StatusCode)
	}
	if _, err := session.ListTools(t.Context(), nil); err == nil {
		t.Fatal("mcp session opened before the policy still answers")
	}
	// Starting TOTP enrollment without confirming it does not count.
	workspaceRequest(t, member, 201, "POST", "/api/v2/me/totp", nil, sameOrigin)
	wantTwoFactorRequired(t, member, "GET", issuePath)
	// Turning it off also needs an owner with recent authentication.
	if out := setTwoFactor(t, admin, a, false, 403); out["code"] != "forbidden" {
		t.Fatalf("admin turning off: %v", out)
	}
	if _, err := d.Owner.Exec(t.Context(), `UPDATE sessions SET recent_auth_at = now() - interval '1 day' WHERE user_id = $1`, ownerID); err != nil {
		t.Fatal(err)
	}
	if out := setTwoFactor(t, owner, a, false, 403); out["code"] != "recent_auth_required" {
		t.Fatalf("stale session turning off: %v", out)
	}
	workspaceRequest(t, owner, 204, "POST", "/api/v2/auth/reauthenticate", map[string]string{"password": workspaceFixturePassword}, sameOrigin)
	// Compliant people, service identities, plugins and other workspaces are unaffected.
	issueRequest(t, owner, 200, "GET", issuePath, nil, "", "")
	issueRequest(t, admin, 200, "GET", issuePath, nil, "", "")
	issueRequest(t, botToken, 200, "GET", issuePath, nil, "", "")
	issueRequest(t, pluginToken, 200, "GET", issuePath, nil, "", "")
	issueRequest(t, pluginToken, 200, "GET", a+"/plugins/self", nil, "", "")
	issueRequest(t, member, 200, "GET", b+"/issues", nil, "", "")
	// Non-members still get 404, not the policy.
	outsider, _ := registerWorkspaceMember(t, owner, b, "outsider@example.test", "member")
	issueRequest(t, outsider, 404, "GET", issues, nil, "", "")

	// Enrolling restores access in the same session, token and stream. A native token minted
	// earlier from a session without a second factor stays refused (ADR 0066); one minted now
	// from the enrolled session works.
	enrollTOTP(t, member)
	issueRequest(t, member, 200, "GET", issuePath, nil, "", "")
	issueRequest(t, memberToken, 200, "GET", issuePath, nil, "", "")
	wantTwoFactorRequired(t, native, "GET", issuePath)
	issueRequest(t, nativeAccessToken(t, member), 200, "GET", issuePath, nil, "", "")
	if res := mcpPost(t, owner.srv, personal["secret"].(string), nil); res.StatusCode != 200 {
		t.Fatalf("mcp after enrolling: %d", res.StatusCode)
	}
	again := openStream(t, member, a)
	registerPasskey(t, guest)
	if workspace, _ := workspaceRequest(t, guest, 200, "GET", a, nil, nil); workspace["callerCompliant"] != true {
		t.Fatalf("guest with passkey: %v", workspace)
	}
	issueRequest(t, guest, 200, "GET", issuePath, nil, "", "")
	keys, _ := workspaceRequest(t, guest, 200, "GET", "/api/v2/me/passkeys", nil, nil)
	workspaceRequest(t, guest, 204, "DELETE", "/api/v2/me/passkeys/"+keys["items"].([]any)[0].(map[string]any)["id"].(string), nil, sameOrigin)
	wantTwoFactorRequired(t, guest, "GET", issuePath)

	// Removing the last factor is allowed and refuses access again, the stream included.
	workspaceRequest(t, member, 204, "DELETE", "/api/v2/me/totp", nil, sameOrigin)
	wantTwoFactorRequired(t, member, "GET", issuePath)
	if m := again.next("permission_revoked"); m["code"] != "two_factor_required" {
		t.Fatalf("stream after removing the factor: %v", m)
	}

	// Turning it off restores access and is audited.
	setTwoFactor(t, owner, a, false, 200)
	if count(t, d, `SELECT count(*) FROM audit_events WHERE action = 'workspace.two_factor_policy_changed' AND details->>'requireTwoFactor' = 'false'`) != 1 {
		t.Fatal("turning off not audited")
	}
	issueRequest(t, member, 200, "GET", issuePath, nil, "", "")
	openStream(t, member, a)
}

// Every workspace route of the generated API applies the policy: a new route cannot skip
// it. Open: reading the workspace, the person's own API tokens (list, revoke), push and
// Live Activity tokens (remove), leaving (DELETE of their own membership, walked here with
// another id), and the two signed webhooks (not people).
func TestTwoFactorPolicyCoversEveryWorkspaceRoute(t *testing.T) {
	d, owner, a, _, ownerID := bootServer(t, httpserver.Deps{Push: testSender(t, startFakeAPNs(t), startFakeAPNs(t))})
	member, memberID := registerWorkspaceMember(t, owner, a, "member@example.test", "member")
	personal, _ := issueRequest(t, member, 201, "POST", a+"/me/api-tokens", fieldObject{"name": "laptop", "scopes": []string{"issues:read"}}, "", "")
	issueRequest(t, member, 204, "POST", a+"/me/push-devices", pushBody(hexToken(3), "sandbox"), "", "")
	enrollTOTP(t, owner)
	setTwoFactor(t, owner, a, true, 200)
	base, _ := url.Parse(origin)
	routes := httpserver.New(httpserver.Deps{Log: slog.New(slog.DiscardHandler), Pool: d.App, Identity: identity.New(d.App), Sec: httpserver.Security{BaseURL: base}}).(chi.Routes)
	open := map[string]bool{
		"GET /api/v2/workspaces/{workspace}":                                        true,
		"GET /api/v2/workspaces/{workspace}/me/api-tokens":                          true,
		"DELETE /api/v2/workspaces/{workspace}/me/api-tokens/{token}":               true,
		"DELETE /api/v2/workspaces/{workspace}/me/push-devices":                     true,
		"DELETE /api/v2/workspaces/{workspace}/agent-runs/{agentRun}/live-activity": true,
		"POST /api/v2/workspaces/{workspace}/git/connections/{connection}/webhook":  true,
		"POST /api/v2/workspaces/{workspace}/automations/{rule}/webhook":            true,
	}
	param := strings.NewReplacer("{workspace}", leafID(a))
	checked := 0
	err := chi.Walk(routes, func(method, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		if !strings.HasPrefix(route, "/api/v2/workspaces/{workspace}") || open[method+" "+route] {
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
	t.Logf("%d workspace routes checked", checked)
	if checked < 150 {
		t.Fatalf("only %d workspace routes found", checked)
	}
	issueRequest(t, owner, 200, "GET", a+"/issues", nil, "", "")

	// Each open route works for the refused member.
	if out, _ := issueRequest(t, member, 200, "GET", a+"/me/api-tokens", nil, "", ""); len(out["items"].([]any)) != 1 {
		t.Fatalf("tokens: %v", out)
	}
	issueRequest(t, member, 204, "DELETE", a+"/me/api-tokens/"+personal["token"].(map[string]any)["id"].(string), nil, "", "")
	issueRequest(t, member, 204, "DELETE", a+"/me/push-devices", fieldObject{"token": hexToken(3)}, "", "")
	if out, _ := issueRequest(t, member, 404, "DELETE", a+"/agent-runs/"+uuid.NewString()+"/live-activity", nil, "", ""); out["code"] == "two_factor_required" {
		t.Fatalf("live activity: %v", out)
	}
	wantTwoFactorRequired(t, member, "DELETE", a+"/members/"+ownerID)
	// Leaving: any member, recent authentication and the workspace ETag; the last owner stays.
	_, res := workspaceRequest(t, member, 200, "GET", a, nil, nil)
	issueRequest(t, member, 204, "DELETE", a+"/members/"+memberID, nil, res.Header.Get("ETag"), "")
	issueRequest(t, member, 404, "GET", a, nil, "", "")
	_, res = workspaceRequest(t, owner, 200, "GET", a, nil, nil)
	if out, _ := issueRequest(t, owner, 409, "DELETE", a+"/members/"+ownerID, nil, res.Header.Get("ETag"), ""); out["code"] != "last_owner" {
		t.Fatalf("last owner leaving: %v", out)
	}
}

// An open stream learns of the policy from the workspace event, not the heartbeat.
func TestTwoFactorPolicyClosesStreamPromptly(t *testing.T) {
	hub := realtime.NewHub(time.Minute)
	go hub.Run(t.Context())
	_, owner, a, _, _ := bootServer(t, httpserver.Deps{Hub: hub, EventHeartbeat: 30 * time.Second})
	member, _ := registerWorkspaceMember(t, owner, a, "member@example.test", "member")
	enrollTOTP(t, owner)
	live := openStream(t, member, a)
	start := time.Now()
	setTwoFactor(t, owner, a, true, 200)
	if m := live.next("permission_revoked"); m["code"] != "two_factor_required" || time.Since(start) > 2*time.Second {
		t.Fatalf("stream after %v: %v", time.Since(start), m)
	}
}

// Refused people get no notifications in any channel; queued email and push are dropped at
// delivery; after enrolling the next one arrives.
func TestTwoFactorPolicyWithholdsNotifications(t *testing.T) {
	sink, err := mailtest.Start()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(sink.Close)
	sender, err := mail.New("smtp://schoty@"+sink.Addr, "pw", "Schoty <schoty@example.test>")
	if err != nil {
		t.Fatal(err)
	}
	sender.Roots = sink.Roots
	apns := startFakeAPNs(t)
	pusher := testSender(t, apns, startFakeAPNs(t))
	d, owner, a, _, _ := bootServer(t, httpserver.Deps{Mail: sender, Push: pusher})
	base, _ := url.Parse(origin)
	jobs := tenancy.New(d.App)
	jobs.EnableEmail(sender, base)
	member, memberID := registerWorkspaceMember(t, owner, a, "member@example.test", "member")
	team := createTeamFixture(t, owner, a, "eng", "Engineering")
	eng := createProjectFixture(t, owner, a, team, "eng", "ENG", "Engineering")
	putTeamFixture(t, owner, a, team, memberID, "member")
	_, path := createGraphIssue(t, owner, a, eng, "Watched", nil)
	issueRequest(t, member, 200, "PUT", path+"/watch", nil, "", "")
	issueRequest(t, member, 200, "PUT", a+"/notification-preferences", fieldObject{"items": []any{fieldObject{"kind": "commented", "inApp": true, "email": true, "push": true}}}, "", "")
	issueRequest(t, member, 204, "POST", a+"/me/push-devices", pushBody(hexToken(4), "sandbox"), "", "")
	enrollTOTP(t, owner)
	n := 0
	comment := func() {
		t.Helper()
		n++
		issueRequest(t, owner, 201, "POST", path+"/comments", fieldObject{"body": document(paragraph(richText("Note")))}, issueTag(t, owner, path), fmt.Sprint("k-", n))
	}
	rows := func(extra string) int {
		return count(t, d, `SELECT count(*) FROM notifications WHERE recipient_id = $1 AND kind = 'commented' AND `+extra, memberID)
	}
	pushJobs := func() int {
		return count(t, d, `SELECT count(*) FROM river_job WHERE kind = 'schoty_push_notification'`)
	}

	// Written before the policy, delivered after it: email dropped, no push sent.
	comment()
	if rows("email_state = 'pending'") != 1 || pushJobs() != 1 {
		t.Fatalf("before: %d rows, %d push jobs", rows("true"), pushJobs())
	}
	setTwoFactor(t, owner, a, true, 200)
	if err := jobs.RunNotificationEmails(t.Context()); err != nil {
		t.Fatal(err)
	}
	deliverPushes(t, d, pusher)
	if rows("email_state = 'dropped'") != 1 || len(sink.Messages()) != 0 || len(apns.take()) != 0 {
		t.Fatalf("delivered to a refused person: %d dropped, %d mails", rows("email_state = 'dropped'"), len(sink.Messages()))
	}
	// Written while refused: nothing.
	comment()
	if rows("true") != 1 || pushJobs() != 1 {
		t.Fatalf("written for a refused person: %d rows, %d push jobs", rows("true"), pushJobs())
	}
	// After enrolling, the next one arrives in every channel.
	enrollTOTP(t, member)
	comment()
	if rows("email_state = 'pending'") != 1 || pushJobs() != 2 {
		t.Fatalf("after enrolling: %d pending, %d push jobs", rows("email_state = 'pending'"), pushJobs())
	}
	if err := jobs.RunNotificationEmails(t.Context()); err != nil {
		t.Fatal(err)
	}
	deliverPushes(t, d, pusher)
	if len(sink.Messages()) != 1 || len(apns.take()) != 1 {
		t.Fatal("not delivered after enrolling")
	}
}

// V77-F3: an approval by a person the two-factor policy refuses does not count.
func TestTwoFactorPolicyRefusedApprovals(t *testing.T) {
	_, owner, workspace, _, _ := bootServer(t, httpserver.Deps{})
	team := createTeamFixture(t, owner, workspace, "eng", "Engineering")
	eng := createProjectFixture(t, owner, workspace, team, "eng", "ENG", "Engineering")
	alice, aliceID := registerWorkspaceMember(t, owner, workspace, "alice@example.test", "member")
	bob, bobID := registerWorkspaceMember(t, owner, workspace, "bob@example.test", "member")
	putTeamFixture(t, owner, workspace, team, aliceID, "member")
	putTeamFixture(t, owner, workspace, team, bobID, "member")
	statuses := []fieldObject{workflowStatus("backlog", "backlog"), workflowStatus("active", "active")}
	flow := draftWorkflow(t, owner, workspace, workflowBody("backlog", statuses, []fieldObject{
		{"id": approveStart, "name": "Start", "from": "backlog", "to": "active", "condition": fieldObject{"kind": "approvals", "count": 1}}}))
	publishWorkflow(t, owner, flow, `"1"`, "initial", nil)
	bindWorkflow(t, owner, eng, flow, 1)
	_, path := createGraphIssue(t, owner, workspace, eng, "Approved", nil)
	issueRequest(t, bob, 200, "POST", path+"/approvals", nil, issueTag(t, bob, path), "")
	if listed, _ := issueRequest(t, alice, 200, "GET", path+"/transitions", nil, "", ""); len(listed["items"].([]any)) != 1 {
		t.Fatalf("before the policy: %v", listed)
	}
	enrollTOTP(t, owner)
	enrollTOTP(t, alice)
	setTwoFactor(t, owner, workspace, true, 200)
	transitionFails(t, alice, path, approveStart, "transition_unavailable", []string{"approvals"})
	enrollTOTP(t, bob)
	transitionTo(t, alice, path, approveStart, "active")
}

// V77-F2: automation rules and recurrences do not act as an owner the two-factor policy
// refuses; they stop with reason owner_two_factor.
func TestTwoFactorPolicyStopsOwnersRules(t *testing.T) {
	cfg := &tenancy.GitConfig{MasterKey: make([]byte, 32)}
	d, owner, workspace, _, _ := bootServer(t, httpserver.Deps{Git: cfg})
	svc := tenancy.New(d.App)
	svc.EnableGit(*cfg)
	team := createTeamFixture(t, owner, workspace, "eng", "Engineering")
	eng := createProjectFixture(t, owner, workspace, team, "eng", "ENG", "Engineering")
	manager, managerID := registerWorkspaceMember(t, owner, workspace, "manager@example.test", "member")
	grantFixture(t, owner, eng, "userId", managerID, "manager")
	issue, _ := createGraphIssue(t, owner, workspace, eng, "Hooked", nil)

	rules := eng + "/automations"
	hook := rule(t, manager, rules, "Hook", definition(map[string]any{"type": "webhook"}, []map[string]any{
		{"id": "note", "type": "action", "action": map[string]any{"type": "issue.comment", "text": "From the webhook"}},
	}, [3]string{"trigger", "note", ""}))
	hookPath := rules + "/" + hook["id"].(string)
	webhookPath := publish(t, manager, hookPath, hook["version"])["webhookPath"].(string)
	secretOut, _ := issueRequest(t, manager, 200, "POST", hookPath+"/webhook-secret", nil, "", "")
	tpl, _ := issueRequest(t, manager, 201, "POST", eng+"/templates", map[string]any{"name": "Standup", "type": "task", "title": "Standup notes"}, "", "")
	recurrence, _ := issueRequest(t, manager, 201, "POST", eng+"/recurrences", map[string]any{"templateId": tpl["id"], "frequency": "daily",
		"startDate": "2026-01-01", "time": "09:00", "timeZone": "UTC"}, "", "")
	next, err := time.Parse(time.RFC3339, recurrence["nextOccurrenceAt"].(string))
	if err != nil {
		t.Fatal(err)
	}

	enrollTOTP(t, owner)
	setTwoFactor(t, owner, workspace, true, 200)
	body := `{"issueKey":"` + issue["key"].(string) + `"}`
	ts := fmt.Sprint(time.Now().Unix())
	mac := hmac.New(sha256.New, []byte(secretOut["secret"].(string)))
	mac.Write([]byte("inbound." + ts + ".delivery-0001." + body))
	req, _ := http.NewRequest("POST", owner.srv.URL+webhookPath, strings.NewReader(body))
	req.Header.Set("X-Schoty-Timestamp", ts)
	req.Header.Set("X-Schoty-Signature", "sha256="+fmt.Sprintf("%x", mac.Sum(nil)))
	req.Header.Set("X-Schoty-Delivery", "delivery-0001")
	res, err := owner.srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != 202 {
		t.Fatalf("delivery: %d", res.StatusCode)
	}
	drain(t, d, svc)
	if n := count(t, d, `SELECT count(*) FROM issue_comments WHERE issue_id = $1`, issue["id"]); n != 0 {
		t.Fatalf("the rule acted as a refused owner: %d comments", n)
	}
	if r, _ := issueRequest(t, owner, 200, "GET", hookPath, nil, "", ""); r["enabled"] != false || r["disabledReason"] != "owner_two_factor" {
		t.Fatalf("rule: %v", r)
	}
	if err := svc.RunDueRecurrences(t.Context(), next.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	if n := count(t, d, `SELECT count(*) FROM issues WHERE title = 'Standup notes'`); n != 0 {
		t.Fatalf("the recurrence acted as a refused owner: %d issues", n)
	}
	if r, _ := issueRequest(t, owner, 200, "GET", eng+"/recurrences/"+recurrence["id"].(string), nil, "", ""); r["state"] != "paused" || r["pauseReason"] != "owner_two_factor" {
		t.Fatalf("recurrence: %v", r)
	}
}

//go:build integration

package httpserver_test

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"schoty/internal/db/dbtest"
	"schoty/internal/httpserver"
	"schoty/internal/outbox"
	"schoty/internal/push"
	"schoty/internal/tenancy"

	"github.com/google/uuid"
	"github.com/riverqueue/river"
)

// fakeAPNs is an HTTP/2 TLS server that records pushes and answers each token with queued
// statuses (then 200).
type fakeAPNs struct {
	*httptest.Server
	mu      sync.Mutex
	got     []apnsPush
	answers map[string][]apnsAnswer
}

type apnsPush struct {
	token  string
	header http.Header
	proto  int
	body   map[string]any
	raw    string
}

type apnsAnswer struct {
	status int
	reason string
}

func startFakeAPNs(t *testing.T) *fakeAPNs {
	f := &fakeAPNs{answers: map[string][]apnsAnswer{}}
	f.Server = httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		p := apnsPush{token: strings.TrimPrefix(r.URL.Path, "/3/device/"), header: r.Header.Clone(), proto: r.ProtoMajor, raw: string(raw)}
		_ = json.Unmarshal(raw, &p.body)
		f.mu.Lock()
		f.got = append(f.got, p)
		answer := apnsAnswer{status: 200}
		if q := f.answers[p.token]; len(q) > 0 {
			answer, f.answers[p.token] = q[0], q[1:]
		}
		f.mu.Unlock()
		w.WriteHeader(answer.status)
		if answer.reason != "" {
			_, _ = w.Write([]byte(`{"reason":"` + answer.reason + `"}`))
		}
	}))
	f.EnableHTTP2 = true
	f.StartTLS()
	t.Cleanup(f.Close)
	return f
}

// take returns and forgets the pushes received so far.
func (f *fakeAPNs) take() []apnsPush {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := f.got
	f.got = nil
	return out
}

func (f *fakeAPNs) answer(token string, a ...apnsAnswer) {
	f.mu.Lock()
	f.answers[token] = a
	f.mu.Unlock()
}

// testSender signs with a fresh key and sends sandbox tokens to one fake and production
// tokens to another, trusting both through a CA file, as an operator's private CA would
// be configured; verification stays on.
func testSender(t *testing.T, sandbox, production *fakeAPNs) *push.Sender {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	s := push.New(key, "KEY1234567", "TEAM123456", []string{testTopic})
	caFile := filepath.Join(t.TempDir(), "apns-test-ca.pem")
	var bundle []byte
	for _, f := range []*fakeAPNs{sandbox, production} {
		bundle = append(bundle, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: f.Certificate().Raw})...)
	}
	if err := os.WriteFile(caFile, bundle, 0o600); err != nil {
		t.Fatal(err)
	}
	raw, _ := os.ReadFile(caFile)
	roots := x509.NewCertPool()
	if !roots.AppendCertsFromPEM(raw) {
		t.Fatal("test CA")
	}
	s.Client.Transport.(*http.Transport).TLSClientConfig.RootCAs = roots
	s.SandboxURL, s.ProductionURL = sandbox.URL, production.URL
	return s
}

// deliverPushes runs the push workers until no push job is left to run (retries included).
// A nil sender runs them as a server without push.
func deliverPushes(t *testing.T, d *dbtest.DB, sender *push.Sender) {
	t.Helper()
	queue, err := outbox.NewQueue(d.App, slog.New(slog.DiscardHandler), func(rc *river.Config) {
		jobs := tenancy.New(d.App)
		if sender != nil {
			jobs.EnablePush(sender)
		}
		jobs.RegisterPush(rc)
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := queue.Start(t.Context()); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = queue.Stop(t.Context()) }()
	deadline := time.Now().Add(30 * time.Second)
	for pendingPushJobs(t, d) > 0 {
		if time.Now().After(deadline) {
			t.Fatal("push jobs did not finish")
		}
		time.Sleep(50 * time.Millisecond)
	}
}

func pendingPushJobs(t *testing.T, d *dbtest.DB) int {
	return count(t, d, `SELECT count(*) FROM river_job WHERE kind LIKE 'schoty_push_%' AND state NOT IN ('completed', 'cancelled', 'discarded')`)
}

func hexToken(b byte) string { return strings.Repeat(string("0123456789abcdef"[b%16]), 64) }

// numberedToken is a distinct token per n.
func numberedToken(n int) string { return fmt.Sprintf("%064x", n+1000) }

const testTopic = "app.schoty.test"

func pushBody(token, env string) fieldObject {
	return fieldObject{"token": token, "environment": env, "topic": testTopic}
}

// loginAs opens another session for an invited member.
func loginAs(t *testing.T, srv *client, email string) *client {
	t.Helper()
	c := &client{t: t, srv: srv.srv}
	body, _ := json.Marshal(map[string]string{"email": email, "password": workspaceFixturePassword})
	code, _, res := c.do("POST", "/api/v2/auth/login", string(body), sameOrigin)
	if code != 200 {
		t.Fatalf("login %s: %d", email, code)
	}
	c.cookie = strings.SplitN(res.Header.Get("Set-Cookie"), ";", 2)[0]
	return c
}

func tokenCount(t *testing.T, d *dbtest.DB, where string, args ...any) int {
	return count(t, d, `SELECT count(*) FROM push_devices WHERE `+where, args...)
}

// Device registration, ownership, session lifecycle and caps (V5-3, D04).
func TestPushDevices(t *testing.T) {
	sandbox, production := startFakeAPNs(t), startFakeAPNs(t)
	d, owner, workspace, workspaceB, _ := bootServer(t, httpserver.Deps{Push: testSender(t, sandbox, production)})
	if inst, _ := workspaceRequest(t, owner, 200, "GET", "/api/v2/instance", nil, nil); inst["pushEnabled"] != true {
		t.Fatalf("instance: %v", inst)
	}
	member, memberID := registerWorkspaceMember(t, owner, workspace, "member@example.com", "member")
	other, otherID := registerWorkspaceMember(t, owner, workspace, "other@example.com", "member")
	third, thirdID := registerWorkspaceMember(t, owner, workspace, "third@example.com", "member")
	devices := workspace + "/me/push-devices"
	prefs, _ := issueRequest(t, member, 200, "GET", workspace+"/notification-preferences", nil, "", "")
	if prefs["pushAvailable"] != true || prefs["items"].([]any)[0].(map[string]any)["push"] != true {
		t.Fatalf("preferences: %v", prefs)
	}
	// All kinds in one request (the contract's maxItems).
	var all []any
	for _, kind := range tenancy.NotificationKinds {
		all = append(all, fieldObject{"kind": kind, "inApp": true, "email": false, "push": true})
	}
	if out, _ := issueRequest(t, member, 200, "PUT", workspace+"/notification-preferences", fieldObject{"items": all}, "", ""); len(out["items"].([]any)) != len(tenancy.NotificationKinds) {
		t.Fatalf("all kinds: %v", out)
	}

	tokA, tokB, tokC := hexToken(1), hexToken(2), hexToken(3)
	for _, bad := range []fieldObject{pushBody("xyz", "sandbox"), pushBody(strings.Repeat("a", 201), "sandbox"), pushBody(tokA, "staging"),
		{"token": tokA, "environment": "sandbox", "topic": "bad topic"}, {"token": tokA, "environment": "sandbox", "topic": testTopic + ".push-type.liveactivity"}} {
		issueRequest(t, member, 422, "POST", devices, bad, "", "")
	}
	// Only the operator's bundle IDs (SCHOTY_APNS_TOPICS) may register.
	if out, _ := issueRequest(t, member, 422, "POST", devices, fieldObject{"token": tokA, "environment": "sandbox", "topic": "app.schoty.other"}, "", ""); out["code"] != "push_topic_not_allowed" {
		t.Fatalf("topic outside the allowlist: %v", out)
	}
	if tokenCount(t, d, `token = $1`, tokA) != 0 {
		t.Fatal("token stored for a topic outside the allowlist")
	}
	issueRequest(t, member, 404, "POST", strings.Replace(devices, workspace, workspaceB, 1), pushBody(tokA, "sandbox"), "", "")
	_, bot := agentToken(t, owner, workspace, "Bot", []string{"issues:read", "agent"})
	if out, _ := issueRequest(t, bot, 403, "POST", devices, pushBody(tokA, "sandbox"), "", ""); out["code"] != "token_not_allowed" {
		t.Fatalf("API token: %v", out)
	}
	issueRequest(t, member, 204, "POST", devices, pushBody(strings.ToUpper(tokA), "sandbox"), "", "")
	if tokenCount(t, d, `token = $1 AND user_id = $2`, tokA, memberID) != 1 {
		t.Fatal("token not stored lower-case for the caller")
	}
	// Another user cannot remove it.
	issueRequest(t, other, 404, "DELETE", devices, fieldObject{"token": tokA}, "", "")
	if tokenCount(t, d, `token = $1`, tokA) != 1 {
		t.Fatal("another user's delete removed the token")
	}

	// Ownership moves with the session: the old owner's logout keeps the new owner's token.
	otherSecond := loginAs(t, owner, "other@example.com")
	issueRequest(t, otherSecond, 204, "POST", devices, pushBody(tokB, "sandbox"), "", "")
	issueRequest(t, third, 204, "POST", devices, pushBody(tokB, "production"), "", "")
	if tokenCount(t, d, `token = $1 AND user_id = $2 AND environment = 'production'
		AND session_id = (SELECT session_id FROM push_devices WHERE token = $1) AND session_id IN (SELECT id FROM sessions WHERE user_id = $2)`, tokB, thirdID) != 1 {
		t.Fatal("re-registration did not move owner and session")
	}
	issueRequest(t, other, 404, "DELETE", devices, fieldObject{"token": tokB}, "", "")
	workspaceRequest(t, otherSecond, 204, "POST", "/api/v2/auth/logout", nil, sameOrigin)
	if tokenCount(t, d, `token = $1`, tokB) != 1 {
		t.Fatal("old owner's logout removed the moved token")
	}

	// Logout of one session deletes only that session's tokens.
	memberSecond := loginAs(t, owner, "member@example.com")
	issueRequest(t, memberSecond, 204, "POST", devices, pushBody(tokC, "sandbox"), "", "")
	workspaceRequest(t, memberSecond, 204, "POST", "/api/v2/auth/logout", nil, sameOrigin)
	if tokenCount(t, d, `token = $1`, tokC) != 0 || tokenCount(t, d, `token = $1`, tokA) != 1 {
		t.Fatal("logout must delete only its own session's token")
	}
	// Revoking a session from the session list deletes its tokens too.
	memberThird := loginAs(t, owner, "member@example.com")
	issueRequest(t, memberThird, 204, "POST", devices, pushBody(tokC, "sandbox"), "", "")
	var session string
	if err := d.Owner.QueryRow(t.Context(), `SELECT session_id::text FROM push_devices WHERE token = $1`, tokC).Scan(&session); err != nil {
		t.Fatal(err)
	}
	workspaceRequest(t, member, 204, "DELETE", "/api/v2/me/sessions/"+session, nil, sameOrigin)
	if tokenCount(t, d, `token = $1`, tokC) != 0 || tokenCount(t, d, `token = $1`, tokA) != 1 {
		t.Fatal("session revoke must delete only that session's token")
	}

	// At most 20 devices per user: the oldest registrations are evicted.
	for i := range 21 {
		issueRequest(t, other, 204, "POST", devices, pushBody(numberedToken(i), "sandbox"), "", "")
	}
	if tokenCount(t, d, `user_id = $1`, otherID) != 20 || tokenCount(t, d, `token = $1`, numberedToken(0)) != 0 || tokenCount(t, d, `token = $1`, numberedToken(20)) != 1 {
		t.Fatalf("cap: %d", tokenCount(t, d, `user_id = $1`, otherID))
	}

	// The sweep deletes tokens of sessions that merely expired, even without a push.
	if _, err := d.Owner.Exec(t.Context(), `UPDATE sessions SET absolute_expires_at = now() - interval '1 second'
		WHERE id = (SELECT session_id FROM push_devices WHERE token = $1)`, tokB); err != nil {
		t.Fatal(err)
	}
	if n, err := tenancy.New(d.App).SweepPushTokens(t.Context()); err != nil || n != 1 {
		t.Fatalf("sweep: %d %v", n, err)
	}
	if tokenCount(t, d, `token = $1`, tokB) != 0 || tokenCount(t, d, `user_id = $1`, otherID) != 20 || tokenCount(t, d, `token = $1`, tokA) != 1 {
		t.Fatal("sweep must delete only the expired session's token")
	}

	// Account disable deletes every token of the user.
	if _, err := d.Owner.Exec(t.Context(), `UPDATE users SET status = 'disabled' WHERE id = $1`, otherID); err != nil {
		t.Fatal(err)
	}
	if n := tokenCount(t, d, `user_id = $1`, otherID); n != 0 {
		t.Fatalf("tokens after disable: %d", n)
	}
	workspaceRequest(t, member, 204, "POST", "/api/v2/auth/logout", nil, sameOrigin)
	if n := tokenCount(t, d, `user_id = $1`, memberID); n != 0 {
		t.Fatalf("tokens after logout: %d", n)
	}
}

// Notification pushes: routing, payload, rechecks at delivery and APNs outcomes.
func TestPushDelivery(t *testing.T) {
	sandbox, production := startFakeAPNs(t), startFakeAPNs(t)
	sender := testSender(t, sandbox, production)
	const metricsToken = "push-metrics-token-for-tests-only"
	d, owner, workspace, _, _ := bootServer(t, httpserver.Deps{Push: sender, MetricsToken: metricsToken})
	team := createTeamFixture(t, owner, workspace, "eng", "Engineering")
	eng := createProjectFixture(t, owner, workspace, team, "eng", "ENG", "Engineering")
	member, memberID := registerWorkspaceMember(t, owner, workspace, "member@example.com", "member")
	leaver, leaverID := registerWorkspaceMember(t, owner, workspace, "leaver@example.com", "member")
	idle, idleID := registerWorkspaceMember(t, owner, workspace, "idle@example.com", "member")
	for _, id := range []string{memberID, leaverID, idleID} {
		putTeamFixture(t, owner, workspace, team, id, "member")
	}
	devices := workspace + "/me/push-devices"
	tokS, tokP, tokL, tokI := hexToken(1), hexToken(2), hexToken(3), hexToken(4)
	issueRequest(t, member, 204, "POST", devices, pushBody(tokS, "sandbox"), "", "")
	issueRequest(t, member, 204, "POST", devices, pushBody(tokP, "production"), "", "")
	issueRequest(t, leaver, 204, "POST", devices, pushBody(tokL, "sandbox"), "", "")
	issueRequest(t, idle, 204, "POST", devices, pushBody(tokI, "sandbox"), "", "")
	n := 0
	assign := func(user, title string) string {
		t.Helper()
		n++
		issue, _ := issueRequest(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(eng), "title": title, "assigneeIds": []string{user}}, "", fmt.Sprint("p", n))
		return issue["id"].(string)
	}
	setPref := func(c *client, inApp bool, pushOn *bool) {
		t.Helper()
		p := fieldObject{"kind": "assigned", "inApp": inApp, "email": false}
		if pushOn != nil {
			p["push"] = *pushOn
		}
		issueRequest(t, c, 200, "PUT", workspace+"/notification-preferences", fieldObject{"items": []any{p}}, "", "")
	}
	queued := func() int {
		return count(t, d, `SELECT count(*) FROM river_job WHERE kind = 'schoty_push_notification' AND state = 'available'`)
	}
	nothingSent := func(what string) {
		t.Helper()
		deliverPushes(t, d, sender)
		if got := len(sandbox.take()) + len(production.take()); got != 0 {
			t.Fatalf("%s: %d pushes", what, got)
		}
	}

	// One push per device, each to its environment's host, with only opaque fields.
	assign(memberID, "SECRET-TITLE")
	var notification string
	if err := d.Owner.QueryRow(t.Context(), `SELECT id::text FROM notifications WHERE recipient_id = $1`, memberID).Scan(&notification); err != nil {
		t.Fatal(err)
	}
	deliverPushes(t, d, sender)
	gotS, gotP := sandbox.take(), production.take()
	if len(gotS) != 1 || gotS[0].token != tokS || len(gotP) != 1 || gotP[0].token != tokP {
		t.Fatalf("routing: sandbox %+v production %+v", gotS, gotP)
	}
	for _, p := range append(gotS, gotP...) {
		h := p.header
		if p.proto != 2 || h.Get("apns-topic") != testTopic || h.Get("apns-push-type") != "alert" || h.Get("apns-collapse-id") != notification ||
			h.Get("apns-expiration") == "" || !strings.HasPrefix(h.Get("authorization"), "bearer ") {
			t.Fatalf("push request: %d %v", p.proto, h)
		}
		aps, schoty := p.body["aps"].(map[string]any), p.body["schoty"].(map[string]any)
		if len(p.body) != 2 || len(aps) != 3 || aps["badge"] != 1.0 || aps["thread-id"] != leafID(workspace) ||
			aps["alert"].(map[string]any)["title-loc-key"] != "SCHOTY_NOTIFICATION_ASSIGNED" || len(aps["alert"].(map[string]any)) != 1 ||
			len(schoty) != 3 || schoty["workspace"] != leafID(workspace) || schoty["notification"] != notification || schoty["instance"] == "" {
			t.Fatalf("payload: %s", p.raw)
		}
		if strings.Contains(p.raw, "SECRET-TITLE") || strings.Contains(p.raw, "ENG-") || strings.Contains(p.raw, "http") || strings.Contains(p.raw, "Owner") {
			t.Fatalf("payload leaks text: %s", p.raw)
		}
	}

	// Push off: nothing queued; omitting push keeps it off. In-app off: no push either,
	// since the app could not fetch what the push names.
	setPref(member, true, new(false))
	assign(memberID, "Quiet")
	if queued() != 0 {
		t.Fatal("queued despite push off")
	}
	setPref(member, true, nil)
	assign(memberID, "Still quiet")
	if queued() != 0 {
		t.Fatal("omitted push turned it back on")
	}
	setPref(member, false, new(true))
	assign(memberID, "No inbox")
	if queued() != 0 {
		t.Fatal("queued with in-app off")
	}
	nothingSent("preferences off")

	// Rechecked at delivery: push turned off, in-app turned off, issue deleted, access lost.
	setPref(member, true, new(true))
	assign(memberID, "Turned off later")
	if queued() != 2 {
		t.Fatalf("queued: %d", queued())
	}
	setPref(member, true, new(false))
	nothingSent("push turned off after queueing")
	setPref(member, true, new(true))
	assign(memberID, "Inbox off later")
	setPref(member, false, new(true))
	nothingSent("in-app turned off after queueing")
	setPref(member, true, new(true))
	deleted := assign(memberID, "Deleted later")
	if _, err := d.Owner.Exec(t.Context(), `UPDATE issues SET deleted_at = now() WHERE id = $1`, deleted); err != nil {
		t.Fatal(err)
	}
	nothingSent("issue deleted after queueing")
	assign(leaverID, "Leaving")
	if queued() != 1 {
		t.Fatal("no push queued for the leaver")
	}
	workspaceRequest(t, owner, 204, "DELETE", workspace+"/teams/"+team+"/members/"+leaverID, nil, workspacePrecondition(workspaceVersion(t, owner, workspace+"/teams/"+team)))
	nothingSent("access revoked after queueing")

	// Expired sessions: not queued, and a device whose session expires after queueing is
	// deleted at delivery.
	assign(idleID, "Before expiry")
	if _, err := d.Owner.Exec(t.Context(), `UPDATE sessions SET idle_expires_at = now() - interval '1 second'
		WHERE id = (SELECT session_id FROM push_devices WHERE token = $1)`, tokI); err != nil {
		t.Fatal(err)
	}
	nothingSent("session expired after queueing")
	if tokenCount(t, d, `token = $1`, tokI) != 0 {
		t.Fatal("device of an expired session kept")
	}
	issueRequest(t, idle, 401, "GET", workspace+"/notification-preferences", nil, "", "")

	metrics := func() string {
		t.Helper()
		req, _ := http.NewRequest("GET", owner.srv.URL+"/metrics", nil)
		req.Header.Set("Authorization", "Bearer "+metricsToken)
		resp, err := owner.srv.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		raw, _ := io.ReadAll(resp.Body)
		return string(raw)
	}

	// A registration from before its bundle ID left the allowlist: a 403 deletes it
	// instead of raising the provider credentials alarm.
	legacy := hexToken(5)
	if _, err := d.Owner.Exec(t.Context(), `INSERT INTO push_devices (token, user_id, session_id, environment, topic)
		SELECT $1, user_id, session_id, 'production', 'app.schoty.legacy' FROM push_devices WHERE token = $2`, legacy, tokP); err != nil {
		t.Fatal(err)
	}
	production.answer(legacy, apnsAnswer{403, "InvalidProviderToken"})
	assign(memberID, "Legacy topic")
	deliverPushes(t, d, sender)
	if got := production.take(); len(got) != 2 || len(sandbox.take()) != 1 {
		t.Fatalf("legacy attempts: %d", len(got))
	}
	if tokenCount(t, d, `token = $1`, legacy) != 0 || tokenCount(t, d, `token = $1`, tokP) != 1 {
		t.Fatal("403 for a topic outside the allowlist must delete only that registration")
	}
	if strings.Contains(metrics(), "schoty_push_provider_auth_failure_timestamp_seconds") {
		t.Fatal("403 for a topic outside the allowlist raised the provider auth alarm")
	}

	// 410 deletes; 503 retries; 403 provider auth retries, keeps the token and is reported.
	sandbox.answer(tokS, apnsAnswer{410, "Unregistered"})
	production.answer(tokP, apnsAnswer{503, "ServiceUnavailable"})
	assign(memberID, "Outcomes")
	deliverPushes(t, d, sender)
	if s, p := len(sandbox.take()), len(production.take()); s != 1 || p != 2 {
		t.Fatalf("attempts: sandbox %d production %d", s, p)
	}
	production.answer(tokP, apnsAnswer{403, "InvalidProviderToken"})
	assign(memberID, "Provider auth")
	deliverPushes(t, d, sender)
	if p := len(production.take()); p != 2 {
		t.Fatalf("provider auth attempts: %d", p)
	}
	if tokenCount(t, d, `token = $1`, tokS) != 0 || tokenCount(t, d, `token = $1`, tokP) != 1 {
		t.Fatal("410 must delete, 503 and 403 must keep")
	}
	if !strings.Contains(metrics(), `schoty_push_provider_auth_failure_timestamp_seconds{reason="InvalidProviderToken"}`) {
		t.Fatal("provider auth failure not in /metrics")
	}

	// Invalid tokens (BadDeviceToken, topic errors) delete the registration; another 4xx is dropped.
	for i, reason := range []string{"BadDeviceToken", "DeviceTokenNotForTopic", "BadTopic", "TopicDisallowed", "BadCollapseId"} {
		tok := numberedToken(i)
		issueRequest(t, member, 204, "POST", devices, pushBody(tok, "production"), "", "")
		production.answer(tok, apnsAnswer{400, reason})
	}
	production.answer(tokP, apnsAnswer{200, ""})
	assign(memberID, "Invalid tokens")
	deliverPushes(t, d, sender)
	if got := len(production.take()); got != 6 {
		t.Fatalf("attempts: %d", got)
	}
	for i := range 4 {
		if tokenCount(t, d, `token = $1`, numberedToken(i)) != 0 {
			t.Fatalf("token %d kept", i)
		}
	}
	if tokenCount(t, d, `token = $1`, numberedToken(4)) != 1 ||
		count(t, d, `SELECT count(*) FROM river_job WHERE kind = 'schoty_push_notification' AND state = 'cancelled'`) != 1 {
		t.Fatal("BadCollapseId must drop the push and keep the token")
	}
}

// Live Activity tokens and run state pushes.
func TestLiveActivityPush(t *testing.T) {
	sandbox, production := startFakeAPNs(t), startFakeAPNs(t)
	sender := testSender(t, sandbox, production)
	d, owner, workspace, _, _ := bootServer(t, httpserver.Deps{Push: sender})
	svc := tenancy.New(d.App)
	svc.EnablePush(sender)
	team := createTeamFixture(t, owner, workspace, "eng", "Engineering")
	eng := createProjectFixture(t, owner, workspace, team, "eng", "ENG", "Engineering")
	member, memberID := registerWorkspaceMember(t, owner, workspace, "member@example.com", "member")
	watcher, watcherID := registerWorkspaceMember(t, owner, workspace, "watcher@example.com", "member")
	quitter, quitterID := registerWorkspaceMember(t, owner, workspace, "quitter@example.com", "member")
	outsider, _ := registerWorkspaceMember(t, owner, workspace, "outsider@example.com", "member")
	for _, id := range []string{memberID, watcherID, quitterID} {
		putTeamFixture(t, owner, workspace, team, id, "member")
	}
	agentID, agent := agentToken(t, owner, workspace, "Triager", []string{"agent"}, eng)
	profile, _ := issueRequest(t, owner, 201, "POST", workspace+"/agent-profiles", fieldObject{"serviceIdentityId": agentID, "displayName": "Triager",
		"avatarColor": "#993366", "capabilities": []string{"planning"}, "startApproval": false}, "", "")
	pipeline := publishedPipeline(t, owner, eng, "Triage", pipelineDef(stage("triage", "planning", nil, false, nil, nil)))
	newRun := func(key string) (string, string) {
		issue, _ := issueRequest(t, owner, 201, "POST", workspace+"/issues", fieldObject{"projectId": leafID(eng), "title": "Agent work"}, "", key)
		run, _ := issueRequest(t, member, 201, "POST", workspace+"/issues/"+issue["id"].(string)+"/agent-runs", fieldObject{"pipelineId": pipeline, "agentProfileId": profile["id"]}, "", "")
		return run["id"].(string), workspace + "/agent-runs/" + run["id"].(string)
	}
	activities := func(where string, args ...any) int {
		return count(t, d, `SELECT count(*) FROM agent_run_live_activities WHERE `+where, args...)
	}
	runID, runPath := newRun("r1")
	live := runPath + "/live-activity"
	tokM, tokW, tokQ := hexToken(1), hexToken(2), hexToken(3)

	// Registration: readable runs only; at most two tokens per run and user (oldest evicted).
	issueRequest(t, outsider, 404, "POST", live, pushBody(tokM, "sandbox"), "", "")
	issueRequest(t, member, 422, "POST", live, pushBody("nothex", "sandbox"), "", "")
	// The bundle ID must be allowed; the Live Activity topic is derived from it, never sent.
	if out, _ := issueRequest(t, member, 422, "POST", live, fieldObject{"token": tokM, "environment": "sandbox", "topic": "app.schoty.other"}, "", ""); out["code"] != "push_topic_not_allowed" {
		t.Fatalf("live activity topic outside the allowlist: %v", out)
	}
	issueRequest(t, member, 422, "POST", live, fieldObject{"token": tokM, "environment": "sandbox", "topic": testTopic + ".push-type.liveactivity"}, "", "")
	for i := range 3 {
		issueRequest(t, member, 204, "POST", live, pushBody(numberedToken(i), "sandbox"), "", "")
	}
	if activities(`user_id = $1`, memberID) != 2 || activities(`token = $1`, numberedToken(0)) != 0 {
		t.Fatalf("cap: %d", activities(`user_id = $1`, memberID))
	}
	issueRequest(t, member, 204, "DELETE", live, nil, "", "")
	issueRequest(t, member, 204, "POST", live, pushBody(tokM, "sandbox"), "", "")
	issueRequest(t, watcher, 204, "POST", live, pushBody(tokW, "production"), "", "")
	// Another user's DELETE removes only their own tokens.
	issueRequest(t, quitter, 204, "DELETE", live, nil, "", "")
	if activities(`run_id = $1`, runID) != 2 {
		t.Fatal("another user's DELETE removed someone's token")
	}

	// Every transition pushes the current state to each token's host.
	expect := func(state, event string, tokens ...string) {
		t.Helper()
		deliverPushes(t, d, sender)
		got := append(sandbox.take(), production.take()...)
		if len(got) != len(tokens) {
			t.Fatalf("%s: %d pushes, want %d", state, len(got), len(tokens))
		}
		for _, p := range got {
			aps := p.body["aps"].(map[string]any)
			cs := aps["content-state"].(map[string]any)
			if !slices.Contains(tokens, p.token) || p.header.Get("apns-push-type") != "liveactivity" || p.header.Get("apns-topic") != testTopic+".push-type.liveactivity" ||
				len(p.body) != 1 || aps["event"] != event || cs["state"] != state || cs["stagesTotal"] != 1.0 || cs["stagesDone"] != 0.0 || len(cs) != 4 ||
				(event == "end") != (aps["dismissal-date"] != nil) {
				t.Fatalf("%s push: %s %s", state, p.token, p.raw)
			}
			// updatedAt is seconds since 2001-01-01 (Foundation's reference date).
			if at := time.Unix(int64(cs["updatedAt"].(float64))+978307200, 0); time.Since(at) > time.Minute || time.Since(at) < -time.Minute {
				t.Fatalf("updatedAt %v", at)
			}
		}
	}
	l := claim(t, agent, workspace, runID)
	expect("leased", "update", tokM, tokW)

	// The watcher loses read access: no push for them, and their token is deleted.
	workspaceRequest(t, owner, 204, "DELETE", workspace+"/teams/"+team+"/members/"+watcherID, nil, workspacePrecondition(workspaceVersion(t, owner, workspace+"/teams/"+team)))
	if _, err := d.Owner.Exec(t.Context(), `UPDATE agent_runs SET lease_expires_at = now() - interval '1 second' WHERE id = $1`, runID); err != nil {
		t.Fatal(err)
	}
	if err := svc.ReapAgentRuns(t.Context()); err != nil {
		t.Fatal(err)
	}
	expect("unknown", "update", tokM)
	if activities(`token = $1`, tokW) != 0 {
		t.Fatal("token of a holder without access kept")
	}
	issueRequest(t, member, 200, "POST", runPath+"/requeue", nil, "", "")
	expect("ready", "update", tokM)
	l = claim(t, agent, workspace, runID)
	expect("leased", "update", tokM)
	issueRequest(t, member, 200, "POST", runPath+"/cancel", nil, "", "")
	expect("cancel_requested", "update", tokM)
	issueRequest(t, agent, 200, "POST", runPath+"/complete", l.with(fieldObject{"outcome": "canceled"}), "", "")
	expect("canceled", "end", tokM)
	if activities(`run_id = $1`, runID) != 0 {
		t.Fatal("tokens of an ended run kept")
	}
	issueRequest(t, member, 409, "POST", live, pushBody(tokM, "sandbox"), "", "")

	// An end push that fails still deletes the token.
	run2, path2 := newRun("r2")
	issueRequest(t, member, 204, "POST", path2+"/live-activity", pushBody(tokM, "sandbox"), "", "")
	l2 := claim(t, agent, workspace, run2)
	expect("leased", "update", tokM)
	sandbox.answer(tokM, apnsAnswer{503, "ServiceUnavailable"})
	issueRequest(t, agent, 200, "POST", path2+"/complete", l2.with(fieldObject{"outcome": "canceled"}), "", "")
	deliverPushes(t, d, sender)
	if got := len(sandbox.take()); got != 1 || activities(`run_id = $1`, run2) != 0 {
		t.Fatalf("failed end: %d attempts, %d tokens", got, activities(`run_id = $1`, run2))
	}

	// Logout and account disable delete tokens of a run that is still going.
	run3, path3 := newRun("r3")
	memberSecond := loginAs(t, owner, "member@example.com")
	issueRequest(t, memberSecond, 204, "POST", path3+"/live-activity", pushBody(tokM, "sandbox"), "", "")
	issueRequest(t, quitter, 204, "POST", path3+"/live-activity", pushBody(tokQ, "sandbox"), "", "")
	issueRequest(t, member, 204, "POST", path3+"/live-activity", pushBody(hexToken(5), "sandbox"), "", "")
	workspaceRequest(t, memberSecond, 204, "POST", "/api/v2/auth/logout", nil, sameOrigin)
	if activities(`token = $1`, tokM) != 0 || activities(`token = $1`, hexToken(5)) != 1 {
		t.Fatal("logout must delete only that session's live activity tokens")
	}
	if _, err := d.Owner.Exec(t.Context(), `UPDATE users SET status = 'disabled' WHERE id = $1`, quitterID); err != nil {
		t.Fatal(err)
	}
	if activities(`run_id = $1 AND user_id = $2`, run3, quitterID) != 0 {
		t.Fatal("disabled account kept its live activity token")
	}
	// The sweep deletes Live Activity tokens of a session that expired.
	if _, err := d.Owner.Exec(t.Context(), `UPDATE sessions SET idle_expires_at = now() - interval '1 second'
		WHERE id = (SELECT session_id FROM agent_run_live_activities WHERE token = $1)`, hexToken(5)); err != nil {
		t.Fatal(err)
	}
	if n, err := svc.SweepPushTokens(t.Context()); err != nil || n != 1 || activities(`token = $1`, hexToken(5)) != 0 {
		t.Fatalf("sweep: %d %v", n, err)
	}
}

// Without APNs credentials registration is refused with a clear problem, the instance
// says push is off, and leftover push jobs are cancelled.
func TestPushDisabled(t *testing.T) {
	d, owner, workspace, _, _ := bootServer(t, httpserver.Deps{})
	if inst, _ := workspaceRequest(t, owner, 200, "GET", "/api/v2/instance", nil, nil); inst["pushEnabled"] != false {
		t.Fatalf("instance: %v", inst)
	}
	if out, _ := issueRequest(t, owner, 409, "POST", workspace+"/me/push-devices", pushBody(hexToken(1), "sandbox"), "", ""); out["code"] != "push_not_configured" {
		t.Fatalf("registration: %v", out)
	}
	if out, _ := issueRequest(t, owner, 409, "POST", workspace+"/agent-runs/"+uuid.NewString()+"/live-activity", pushBody(hexToken(1), "sandbox"), "", ""); out["code"] != "push_not_configured" {
		t.Fatalf("live activity registration: %v", out)
	}
	if prefs, _ := issueRequest(t, owner, 200, "GET", workspace+"/notification-preferences", nil, "", ""); prefs["pushAvailable"] != false {
		t.Fatalf("preferences: %v", prefs)
	}
	if n := count(t, d, `SELECT count(*) FROM push_devices`); n != 0 {
		t.Fatal("token stored without push")
	}
	if _, err := d.Owner.Exec(t.Context(), `INSERT INTO river_job (args, kind, max_attempts, queue, state, scheduled_at) VALUES
		('{"workspace":"00000000-0000-0000-0000-000000000001","notification":"00000000-0000-0000-0000-000000000002","device":"00000000-0000-0000-0000-000000000003"}',
		 'schoty_push_notification', 8, 'push', 'available', now()),
		('{"workspace":"00000000-0000-0000-0000-000000000001","activity":"00000000-0000-0000-0000-000000000004"}', 'schoty_push_live_activity', 8, 'push', 'available', now())`); err != nil {
		t.Fatal(err)
	}
	deliverPushes(t, d, nil)
	if n := count(t, d, `SELECT count(*) FROM river_job WHERE kind LIKE 'schoty_push_%' AND state = 'cancelled'`); n != 2 {
		t.Fatalf("leftover push jobs cancelled: %d", n)
	}
}

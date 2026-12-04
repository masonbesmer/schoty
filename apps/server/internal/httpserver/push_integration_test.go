//go:build integration

package httpserver_test

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"schoty/internal/db/dbtest"
	"schoty/internal/httpserver"
	"schoty/internal/outbox"
	"schoty/internal/push"
	"schoty/internal/tenancy"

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

// testSender signs with a fresh key and trusts the fake server's certificate through a CA
// file, as an operator's private CA would be configured; verification stays on.
func testSender(t *testing.T, f *fakeAPNs) *push.Sender {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	s := push.New(key, "KEY1234567", "TEAM123456")
	caFile := filepath.Join(t.TempDir(), "apns-test-ca.pem")
	if err := os.WriteFile(caFile, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: f.Certificate().Raw}), 0o600); err != nil {
		t.Fatal(err)
	}
	raw, _ := os.ReadFile(caFile)
	roots := x509.NewCertPool()
	if !roots.AppendCertsFromPEM(raw) {
		t.Fatal("test CA")
	}
	s.Client.Transport.(*http.Transport).TLSClientConfig.RootCAs = roots
	s.ProductionURL, s.SandboxURL = f.URL, f.URL
	return s
}

// deliverPushes runs the push workers until no push job is left to run (retries included).
func deliverPushes(t *testing.T, d *dbtest.DB, sender *push.Sender) {
	t.Helper()
	queue, err := outbox.NewQueue(d.App, slog.New(slog.DiscardHandler), func(rc *river.Config) {
		jobs := tenancy.New(d.App)
		jobs.EnablePush(sender)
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
	for count(t, d, `SELECT count(*) FROM river_job WHERE kind LIKE 'schoty_push_%' AND state NOT IN ('completed', 'cancelled', 'discarded')`) > 0 {
		if time.Now().After(deadline) {
			t.Fatal("push jobs did not finish")
		}
		time.Sleep(50 * time.Millisecond)
	}
}

func hexToken(b byte) string { return strings.Repeat(string("0123456789abcdef"[b%16]), 64) }

const testTopic = "app.schoty.test"

func pushBody(token, env string) fieldObject {
	return fieldObject{"token": token, "environment": env, "topic": testTopic}
}

// Push devices, notification pushes and Live Activities against a fake APNs (V5-3, D04).
func TestPush(t *testing.T) {
	apns := startFakeAPNs(t)
	sender := testSender(t, apns)
	d, owner, org, orgB, _ := bootServer(t, httpserver.Deps{Push: sender})
	if inst, _ := orgRequest(t, owner, 200, "GET", "/api/v1/instance", nil, nil); inst["pushEnabled"] != true {
		t.Fatalf("instance: %v", inst)
	}
	team := createTeamFixture(t, owner, org, "eng", "Engineering")
	eng := createProjectFixture(t, owner, org, team, "eng", "ENG", "Engineering")
	member, memberID := registerOrgMember(t, owner, org, "member@example.com", "member")
	other, otherID := registerOrgMember(t, owner, org, "other@example.com", "member")
	leaver, leaverID := registerOrgMember(t, owner, org, "leaver@example.com", "member")
	outsider, _ := registerOrgMember(t, owner, org, "outsider@example.com", "member")
	for _, id := range []string{memberID, otherID, leaverID} {
		putTeamFixture(t, owner, org, team, id, "member")
	}
	devices := org + "/me/push-devices"
	prefs, _ := issueRequest(t, member, 200, "GET", org+"/notification-preferences", nil, "", "")
	if prefs["pushAvailable"] != true || prefs["items"].([]any)[0].(map[string]any)["push"] != true {
		t.Fatalf("preferences: %v", prefs)
	}

	// Registration: validated, scoped to the caller's organization and session.
	tokA, tokA2, tokB, tokL := hexToken(1), hexToken(2), hexToken(3), hexToken(4)
	for _, bad := range []fieldObject{pushBody("xyz", "sandbox"), pushBody(strings.Repeat("a", 201), "sandbox"), pushBody(tokA, "staging"),
		{"token": tokA, "environment": "sandbox", "topic": "bad topic"}, {"token": tokA, "environment": "sandbox", "topic": testTopic + ".push-type.liveactivity"}} {
		issueRequest(t, member, 422, "POST", devices, bad, "", "")
	}
	issueRequest(t, member, 404, "POST", strings.Replace(devices, org, orgB, 1), pushBody(tokA, "sandbox"), "", "")
	_, bot := agentToken(t, owner, org, "Bot", []string{"issues:read", "agent"})
	if out, _ := issueRequest(t, bot, 403, "POST", devices, pushBody(tokA, "sandbox"), "", ""); out["code"] != "token_not_allowed" {
		t.Fatalf("API token: %v", out)
	}
	issueRequest(t, member, 204, "POST", devices, pushBody(strings.ToUpper(tokA), "sandbox"), "", "")
	issueRequest(t, member, 204, "POST", devices, pushBody(tokA2, "production"), "", "")
	// Another user cannot remove it; registering it moves it, and the first owner then can't.
	issueRequest(t, other, 404, "DELETE", devices, fieldObject{"token": tokA}, "", "")
	issueRequest(t, other, 204, "POST", devices, pushBody(tokB, "sandbox"), "", "")
	issueRequest(t, other, 204, "POST", devices, pushBody(tokB, "sandbox"), "", "")
	issueRequest(t, leaver, 204, "POST", devices, pushBody(tokB, "sandbox"), "", "")
	if n := count(t, d, `SELECT count(*) FROM push_devices WHERE token = $1 AND user_id = $2`, tokB, leaverID); n != 1 {
		t.Fatal("re-registration did not move the token")
	}
	issueRequest(t, other, 404, "DELETE", devices, fieldObject{"token": tokB}, "", "")

	// A notification: one push per device of the recipient, only opaque fields.
	issueRequest(t, owner, 201, "POST", org+"/issues", fieldObject{"projectId": leafID(eng), "title": "SECRET-TITLE", "assigneeIds": []string{memberID}}, "", "p1")
	var notification string
	if err := d.Owner.QueryRow(t.Context(), `SELECT id::text FROM notifications WHERE recipient_id = $1`, memberID).Scan(&notification); err != nil {
		t.Fatal(err)
	}
	deliverPushes(t, d, sender)
	got := apns.take()
	if len(got) != 2 || got[0].token == got[1].token {
		t.Fatalf("pushes: %+v", got)
	}
	for _, p := range got {
		h := p.header
		if p.proto != 2 || (p.token != tokA && p.token != tokA2) || h.Get("apns-topic") != testTopic || h.Get("apns-push-type") != "alert" ||
			h.Get("apns-collapse-id") != notification || h.Get("apns-expiration") == "" || !strings.HasPrefix(h.Get("authorization"), "bearer ") {
			t.Fatalf("push request: %d %s %v", p.proto, p.token, h)
		}
		aps, schoty := p.body["aps"].(map[string]any), p.body["schoty"].(map[string]any)
		if len(p.body) != 2 || len(aps) != 3 || aps["badge"] != 1.0 || aps["thread-id"] != leafID(org) ||
			aps["alert"].(map[string]any)["title-loc-key"] != "SCHOTY_NOTIFICATION_ASSIGNED" || len(aps["alert"].(map[string]any)) != 1 ||
			len(schoty) != 3 || schoty["org"] != leafID(org) || schoty["notification"] != notification || schoty["instance"] == "" {
			t.Fatalf("payload: %s", p.raw)
		}
		if strings.Contains(p.raw, "SECRET-TITLE") || strings.Contains(p.raw, "ENG-") || strings.Contains(p.raw, "http") || strings.Contains(p.raw, "Owner") {
			t.Fatalf("payload leaks text: %s", p.raw)
		}
	}

	// Preference off: nothing is queued; the in-app notification stays.
	issueRequest(t, member, 200, "PUT", org+"/notification-preferences", fieldObject{"items": []any{fieldObject{"kind": "assigned", "inApp": true, "email": false, "push": false}}}, "", "")
	issueRequest(t, owner, 201, "POST", org+"/issues", fieldObject{"projectId": leafID(eng), "title": "Quiet", "assigneeIds": []string{memberID}}, "", "p2")
	if n := count(t, d, `SELECT count(*) FROM river_job WHERE kind = 'schoty_push_notification' AND state = 'available'`); n != 0 {
		t.Fatalf("queued despite preference: %d", n)
	}
	deliverPushes(t, d, sender)
	if got := apns.take(); len(got) != 0 {
		t.Fatalf("pushed despite preference: %d", len(got))
	}
	// Omitting push keeps it off.
	issueRequest(t, member, 200, "PUT", org+"/notification-preferences", fieldObject{"items": []any{fieldObject{"kind": "assigned", "inApp": true, "email": false}}}, "", "")
	issueRequest(t, owner, 201, "POST", org+"/issues", fieldObject{"projectId": leafID(eng), "title": "Still quiet", "assigneeIds": []string{memberID}}, "", "p3")
	deliverPushes(t, d, sender)
	if got := apns.take(); len(got) != 0 {
		t.Fatal("omitted push turned the channel back on")
	}

	// Access lost between the notification and delivery: nothing is sent.
	issueRequest(t, owner, 201, "POST", org+"/issues", fieldObject{"projectId": leafID(eng), "title": "Leaving", "assigneeIds": []string{leaverID}}, "", "p4")
	if n := count(t, d, `SELECT count(*) FROM river_job WHERE kind = 'schoty_push_notification' AND state = 'available'`); n != 1 {
		t.Fatalf("queued pushes for the leaver: %d", n)
	}
	orgRequest(t, owner, 204, "DELETE", org+"/teams/"+team+"/members/"+leaverID, nil, orgPrecondition(orgVersion(t, owner, org+"/teams/"+team)))
	deliverPushes(t, d, sender)
	if got := apns.take(); len(got) != 0 {
		t.Fatal("pushed after access was revoked")
	}

	// Unregistered (410) deletes the token; 503 is retried with backoff; another 4xx is dropped.
	issueRequest(t, member, 200, "PUT", org+"/notification-preferences", fieldObject{"items": []any{fieldObject{"kind": "assigned", "inApp": true, "email": false, "push": true}}}, "", "")
	apns.mu.Lock()
	apns.answers[tokA] = []apnsAnswer{{410, "Unregistered"}}
	apns.answers[tokA2] = []apnsAnswer{{503, "ServiceUnavailable"}}
	apns.mu.Unlock()
	issueRequest(t, owner, 201, "POST", org+"/issues", fieldObject{"projectId": leafID(eng), "title": "Retry", "assigneeIds": []string{memberID}}, "", "p5")
	deliverPushes(t, d, sender)
	got = apns.take()
	perToken := map[string]int{}
	for _, p := range got {
		perToken[p.token]++
	}
	if perToken[tokA] != 1 || perToken[tokA2] != 2 {
		t.Fatalf("deliveries per token: %v", perToken)
	}
	if n := count(t, d, `SELECT count(*) FROM push_devices WHERE token = $1`, tokA); n != 0 {
		t.Fatal("unregistered token kept")
	}
	apns.mu.Lock()
	apns.answers[tokA2] = []apnsAnswer{{400, "BadTopic"}}
	apns.mu.Unlock()
	issueRequest(t, owner, 201, "POST", org+"/issues", fieldObject{"projectId": leafID(eng), "title": "Refused", "assigneeIds": []string{memberID}}, "", "p6")
	deliverPushes(t, d, sender)
	if got := apns.take(); len(got) != 1 || count(t, d, `SELECT count(*) FROM push_devices WHERE token = $1`, tokA2) != 1 ||
		count(t, d, `SELECT count(*) FROM river_job WHERE kind = 'schoty_push_notification' AND state = 'cancelled'`) != 1 {
		t.Fatalf("refused push: %d", len(got))
	}

	// Live Activities: only for a run the caller can read and that has not finished.
	agentID, agent := agentToken(t, owner, org, "Triager", []string{"agent"}, eng)
	profile, _ := issueRequest(t, owner, 201, "POST", org+"/agent-profiles", fieldObject{"serviceIdentityId": agentID, "displayName": "Triager",
		"avatarColor": "#993366", "capabilities": []string{"planning"}, "startApproval": false}, "", "")
	pipeline := publishedPipeline(t, owner, eng, "Triage", pipelineDef(stage("triage", "planning", nil, false, nil, nil)))
	runIssue, _ := issueRequest(t, owner, 201, "POST", org+"/issues", fieldObject{"projectId": leafID(eng), "title": "Agent work"}, "", "p7")
	run, _ := issueRequest(t, member, 201, "POST", org+"/issues/"+runIssue["id"].(string)+"/agent-runs", fieldObject{"pipelineId": pipeline, "agentProfileId": profile["id"]}, "", "")
	runPath := org + "/agent-runs/" + run["id"].(string)
	live := runPath + "/live-activity"
	issueRequest(t, outsider, 404, "POST", live, pushBody(tokL, "sandbox"), "", "")
	issueRequest(t, member, 422, "POST", live, pushBody("nothex", "sandbox"), "", "")
	issueRequest(t, member, 204, "POST", live, pushBody(tokL, "sandbox"), "", "")
	l := claim(t, agent, org, run["id"].(string))
	deliverPushes(t, d, sender)
	got = apns.take()
	if len(got) != 1 || got[0].token != tokL || got[0].header.Get("apns-push-type") != "liveactivity" ||
		got[0].header.Get("apns-topic") != testTopic+".push-type.liveactivity" {
		t.Fatalf("live activity push: %+v", got)
	}
	aps := got[0].body["aps"].(map[string]any)
	state := aps["content-state"].(map[string]any)
	if len(got[0].body) != 1 || aps["event"] != "update" || state["state"] != "leased" || state["stagesDone"] != 0.0 || state["stagesTotal"] != 1.0 ||
		state["updatedAt"] == nil || len(state) != 4 || aps["dismissal-date"] != nil {
		t.Fatalf("update payload: %s", got[0].raw)
	}
	issueRequest(t, agent, 200, "POST", runPath+"/complete", l.with(fieldObject{"outcome": "canceled"}), "", "")
	deliverPushes(t, d, sender)
	got = apns.take()
	if len(got) != 1 {
		t.Fatalf("end pushes: %d", len(got))
	}
	aps = got[0].body["aps"].(map[string]any)
	if aps["event"] != "end" || aps["content-state"].(map[string]any)["state"] != "canceled" || aps["dismissal-date"] == nil {
		t.Fatalf("end payload: %s", got[0].raw)
	}
	if n := count(t, d, `SELECT count(*) FROM agent_run_live_activities`); n != 0 {
		t.Fatal("ended activity token kept")
	}
	issueRequest(t, member, 409, "POST", live, pushBody(tokL, "sandbox"), "", "")
	issueRequest(t, member, 204, "DELETE", live, nil, "", "")

	// Logout of the registering session and account disable remove the tokens.
	issueRequest(t, other, 204, "POST", devices, pushBody(hexToken(5), "sandbox"), "", "")
	issueRequest(t, member, 204, "POST", devices, pushBody(hexToken(6), "sandbox"), "", "")
	orgRequest(t, member, 204, "POST", "/api/v1/auth/logout", nil, sameOrigin)
	if n := count(t, d, `SELECT count(*) FROM push_devices WHERE user_id = $1`, memberID); n != 0 {
		t.Fatalf("tokens after logout: %d", n)
	}
	if _, err := d.Owner.Exec(t.Context(), `UPDATE users SET status = 'disabled' WHERE id = $1`, otherID); err != nil {
		t.Fatal(err)
	}
	if n := count(t, d, `SELECT count(*) FROM push_devices WHERE user_id = $1`, otherID); n != 0 {
		t.Fatalf("tokens after disable: %d", n)
	}
}

// Without APNs credentials registration is refused with a clear problem and the instance
// says push is off.
func TestPushDisabled(t *testing.T) {
	d, owner, org, _, _ := bootServer(t, httpserver.Deps{})
	if inst, _ := orgRequest(t, owner, 200, "GET", "/api/v1/instance", nil, nil); inst["pushEnabled"] != false {
		t.Fatalf("instance: %v", inst)
	}
	if out, _ := issueRequest(t, owner, 409, "POST", org+"/me/push-devices", pushBody(hexToken(1), "sandbox"), "", ""); out["code"] != "push_not_configured" {
		t.Fatalf("registration: %v", out)
	}
	if prefs, _ := issueRequest(t, owner, 200, "GET", org+"/notification-preferences", nil, "", ""); prefs["pushAvailable"] != false {
		t.Fatalf("preferences: %v", prefs)
	}
	if n := count(t, d, `SELECT count(*) FROM push_devices`); n != 0 {
		t.Fatal("token stored without push")
	}
}

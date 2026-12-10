package push

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"math/big"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"
)

func testKey(t *testing.T) (*ecdsa.PrivateKey, []byte) {
	t.Helper()
	k, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKCS8PrivateKey(k)
	if err != nil {
		t.Fatal(err)
	}
	return k, pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})
}

func TestParseKey(t *testing.T) {
	k, p8 := testKey(t)
	got, err := ParseKey(p8)
	if err != nil || !got.Equal(k) {
		t.Fatalf("parse: %v", err)
	}
	other, _ := ecdsa.GenerateKey(elliptic.P384(), rand.Reader)
	der, _ := x509.MarshalPKCS8PrivateKey(other)
	for name, in := range map[string][]byte{"empty": nil, "garbage": []byte("nope"),
		"p384": pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}),
		"type": pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: der})} {
		if _, err := ParseKey(in); err == nil {
			t.Errorf("%s accepted", name)
		}
	}
}

// The provider token is an ES256 JWT that verifies with the key's public half and is
// reused until 50 minutes have passed.
func TestProviderToken(t *testing.T) {
	k, _ := testKey(t)
	s := New(k, "KEY1234567", "TEAM123456", []string{"app.schoty"})
	now := time.Unix(1_800_000_000, 0)
	s.now = func() time.Time { return now }
	tok, err := s.providerToken()
	if err != nil {
		t.Fatal(err)
	}
	parts := strings.Split(tok, ".")
	if len(parts) != 3 {
		t.Fatalf("token: %q", tok)
	}
	dec := base64.RawURLEncoding
	var header, claims map[string]any
	h, _ := dec.DecodeString(parts[0])
	c, _ := dec.DecodeString(parts[1])
	if json.Unmarshal(h, &header) != nil || json.Unmarshal(c, &claims) != nil {
		t.Fatal("undecodable token")
	}
	if header["alg"] != "ES256" || header["kid"] != "KEY1234567" || claims["iss"] != "TEAM123456" || claims["iat"] != float64(now.Unix()) || len(claims) != 2 {
		t.Fatalf("header %v claims %v", header, claims)
	}
	sig, _ := dec.DecodeString(parts[2])
	digest := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
	if len(sig) != 64 || !ecdsa.Verify(&k.PublicKey, digest[:], new(big.Int).SetBytes(sig[:32]), new(big.Int).SetBytes(sig[32:])) {
		t.Fatal("signature does not verify with the public key")
	}

	now = now.Add(49 * time.Minute)
	if again, _ := s.providerToken(); again != tok {
		t.Fatal("token refreshed before 50 minutes")
	}
	now = now.Add(time.Minute)
	fresh, _ := s.providerToken()
	if fresh == tok {
		t.Fatal("token not refreshed at 50 minutes")
	}
	s.expire(fresh)
	if again, _ := s.providerToken(); again == fresh {
		t.Fatal("expired token reused")
	}
}

func TestClassify(t *testing.T) {
	expired := false
	for _, c := range []struct {
		status int
		reason string
		want   error
	}{
		{200, "", nil},
		{410, "Unregistered", ErrUnregistered},
		{410, "ExpiredToken", ErrUnregistered},
		{400, "BadDeviceToken", ErrInvalidToken},
		{400, "DeviceTokenNotForTopic", ErrInvalidToken},
		{400, "TopicDisallowed", ErrInvalidToken},
		{400, "MissingTopic", ErrProviderAuth},
		{403, "MissingProviderToken", ErrProviderAuth},
		{403, "BadCertificateEnvironment", ErrProviderAuth},
		{429, "TooManyRequests", ErrRetry},
		{500, "InternalServerError", ErrRetry},
		{503, "ServiceUnavailable", ErrRetry},
		{403, "ExpiredProviderToken", ErrRetry},
		{400, "BadTopic", ErrInvalidToken},
		{403, "InvalidProviderToken", ErrProviderAuth},
		{400, "BadCollapseId", ErrRejected},
		{413, "PayloadTooLarge", ErrRejected},
	} {
		err := classify(c.status, c.reason, func() { expired = true })
		if c.want == nil && err != nil || c.want != nil && !errors.Is(err, c.want) {
			t.Errorf("%d %s: %v", c.status, c.reason, err)
		}
	}
	if !expired {
		t.Error("ExpiredProviderToken did not drop the cached token")
	}
}

// Payloads carry only opaque fields: no alert title, body, subtitle or URL.
func TestPayloadsHaveNoText(t *testing.T) {
	var alert map[string]map[string]any
	if err := json.Unmarshal(AlertPayload("assigned", 3, "inst", "workspace", "notif"), &alert); err != nil {
		t.Fatal(err)
	}
	if len(alert) != 2 || len(alert["aps"]) != 3 || len(alert["schoty"]) != 3 {
		t.Fatalf("payload keys: %v", alert)
	}
	a := alert["aps"]["alert"].(map[string]any)
	if len(a) != 1 || a["title-loc-key"] != "SCHOTY_NOTIFICATION_ASSIGNED" || alert["aps"]["badge"] != 3.0 || alert["aps"]["thread-id"] != "workspace" {
		t.Fatalf("aps: %v", alert["aps"])
	}
	if s := alert["schoty"]; s["instance"] != "inst" || s["workspace"] != "workspace" || s["notification"] != "notif" {
		t.Fatalf("schoty: %v", s)
	}

	now := time.Unix(1_800_000_000, 0)
	var live map[string]map[string]any
	_ = json.Unmarshal(LiveActivityPayload("running", 1, 3, now.Add(-time.Minute), false, now), &live)
	aps := live["aps"]
	cs := aps["content-state"].(map[string]any)
	if len(live) != 1 || aps["event"] != "update" || aps["dismissal-date"] != nil || len(cs) != 4 || cs["state"] != "running" ||
		cs["stagesDone"] != 1.0 || cs["stagesTotal"] != 3.0 || cs["updatedAt"] != float64(now.Unix()-60-978307200) {
		t.Fatalf("update: %v", live)
	}
	_ = json.Unmarshal(LiveActivityPayload("succeeded", 3, 3, now, true, now), &live)
	if aps := live["aps"]; aps["event"] != "end" || aps["dismissal-date"] != float64(now.Add(LiveActivityDismissal).Unix()) {
		t.Fatalf("end: %v", live)
	}
}

// Send speaks HTTP/2 over verified TLS with the provider token and APNs headers.
func TestSend(t *testing.T) {
	var got *http.Request
	status, reason := 200, ""
	srv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = r
		w.WriteHeader(status)
		if reason != "" {
			_, _ = w.Write([]byte(`{"reason":"` + reason + `"}`))
		}
	}))
	srv.EnableHTTP2 = true
	srv.StartTLS()
	defer srv.Close()
	k, _ := testKey(t)
	s := New(k, "KEY1234567", "TEAM123456", []string{"app.schoty"})
	roots := x509.NewCertPool()
	roots.AddCert(srv.Certificate())
	s.Client.Transport.(*http.Transport).TLSClientConfig.RootCAs = roots
	s.ProductionURL, s.SandboxURL = srv.URL, srv.URL
	token := strings.Repeat("ab", 32)
	req := Request{Token: token, Topic: "app.schoty", PushType: "alert", CollapseID: "c1", Expiration: time.Unix(1_800_000_000, 0), Priority: 10, Payload: []byte(`{}`)}
	if err := s.Send(t.Context(), req); err != nil {
		t.Fatal(err)
	}
	if got.ProtoMajor != 2 || got.URL.Path != "/3/device/"+token || got.Header.Get("apns-topic") != "app.schoty" || got.Header.Get("apns-push-type") != "alert" ||
		got.Header.Get("apns-collapse-id") != "c1" || got.Header.Get("apns-expiration") != "1800000000" || got.Header.Get("apns-priority") != "10" ||
		!strings.HasPrefix(got.Header.Get("authorization"), "bearer ey") {
		t.Fatalf("request: %v %s %v", got.Proto, got.URL, got.Header)
	}
	if at, _ := s.LastAuthFailure(); !at.IsZero() {
		t.Fatal("auth failure before any")
	}
	status, reason = 403, "InvalidProviderToken"
	if err := s.Send(t.Context(), req); !errors.Is(err, ErrProviderAuth) {
		t.Fatalf("403: %v", err)
	}
	if at, why := s.LastAuthFailure(); at.IsZero() || why != "InvalidProviderToken" {
		t.Fatalf("auth failure not recorded: %v %q", at, why)
	}
	// A 403 for a bundle ID outside the allowlist blames the registration, not the key.
	recorded, _ := s.LastAuthFailure()
	status, reason = 403, "Forbidden"
	for _, topic := range []string{"app.other", "app.other" + LiveActivitySuffix} {
		other := req
		other.Topic = topic
		if err := s.Send(t.Context(), other); !errors.Is(err, ErrInvalidToken) {
			t.Fatalf("403 for %s: %v", topic, err)
		}
	}
	if at, why := s.LastAuthFailure(); !at.Equal(recorded) || why != "InvalidProviderToken" {
		t.Fatalf("auth failure recorded for a topic outside the allowlist: %v %q", at, why)
	}
	status, reason = 410, "Unregistered"
	if err := s.Send(t.Context(), req); !errors.Is(err, ErrUnregistered) || strings.Contains(err.Error(), token) {
		t.Fatalf("410: %v", err)
	}
	// A certificate the client does not trust is a failure, never skipped.
	trusted := s.Client
	s.Client = New(k, "KEY1234567", "TEAM123456", []string{"app.schoty"}).Client
	if err := s.Send(t.Context(), req); !errors.Is(err, ErrRetry) || !strings.Contains(err.Error(), "certificate") || strings.Contains(err.Error(), token) {
		t.Fatalf("untrusted server: %v", err)
	}
	s.Client = trusted
	srv.Close()
	if err := s.Send(t.Context(), req); !errors.Is(err, ErrRetry) || strings.Contains(err.Error(), token) {
		t.Fatalf("transport error: %v", err)
	}
}

func TestRedact(t *testing.T) {
	if got := Redact(strings.Repeat("ab", 32)); got != "abababab…" {
		t.Fatal(got)
	}
}

// The Live Activity content state matches the shared fixture the iOS app decodes;
// updatedAt 821707200 is 2027-01-15T12:00:00Z in seconds since 2001-01-01.
func TestLiveActivityContentStateFixture(t *testing.T) {
	raw, err := os.ReadFile("../../../../packages/api-contract/fixtures/live-activity-content-state.json")
	if err != nil {
		t.Fatal(err)
	}
	var want, got map[string]any
	_ = json.Unmarshal(raw, &want)
	var payload map[string]map[string]any
	at := time.Date(2027, 1, 15, 12, 0, 0, 0, time.UTC)
	_ = json.Unmarshal(LiveActivityPayload("running", 1, 3, at, false, at), &payload)
	got = payload["aps"]["content-state"].(map[string]any)
	if !reflect.DeepEqual(want, got) {
		t.Fatalf("content state %v, fixture %v", got, want)
	}
}

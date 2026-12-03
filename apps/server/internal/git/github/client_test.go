package github

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestHTTPClientRefusesPrivateAddresses(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(204) }))
	defer srv.Close()
	host, _, _ := strings.Cut(strings.TrimPrefix(srv.URL, "http://"), ":")
	if _, err := HTTPClient(nil).Get(srv.URL); err == nil || !strings.Contains(err.Error(), "non-public") {
		t.Fatalf("loopback allowed without configuration: %v", err)
	}
	res, err := HTTPClient([]string{host}).Get(srv.URL)
	if err != nil || res.StatusCode != 204 {
		t.Fatalf("configured private host refused: %v", err)
	}
	for _, a := range []string{"10.0.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "::1", "fd00::1"} {
		if publicAddr(mustAddr(t, a)) {
			t.Errorf("%s treated as public", a)
		}
	}
	if !publicAddr(mustAddr(t, "140.82.112.3")) {
		t.Error("public address refused")
	}
}

func TestParseBaseURL(t *testing.T) {
	for _, bad := range []string{"http://api.github.com", "https://user:pw@ghe.lan/api/v3", "https://ghe.lan/api/v3?x=1", "ftp://x", "https://"} {
		if _, err := ParseBaseURL(bad); err == nil {
			t.Errorf("accepted %q", bad)
		}
	}
	if u, err := ParseBaseURL("https://ghe.example.lan/api/v3/"); err != nil || u.String() != "https://ghe.example.lan/api/v3" {
		t.Fatalf("GHES URL: %v %v", u, err)
	}
}

func TestCombineCI(t *testing.T) {
	cases := map[string][]string{"": nil, "success": {"success", "neutral"}, "pending": {"success", "queued"}, "failure": {"pending", "timed_out", "success"}}
	for want, in := range cases {
		if got := CombineCI(in...); got != want {
			t.Errorf("CombineCI(%v) = %q, want %q", in, got, want)
		}
	}
}

func TestRateLimitAndRedirects(t *testing.T) {
	reset := time.Now().Add(10 * time.Minute).Unix()
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/rate_limit":
			w.Header().Set("X-RateLimit-Remaining", "0")
			w.Header().Set("X-RateLimit-Reset", jsonInt(reset))
			w.WriteHeader(403)
		case "/repos/a/b":
			http.Redirect(w, r, "https://elsewhere.example/repos/a/b", http.StatusFound)
		}
	}))
	defer srv.Close()
	base, _ := url.Parse(srv.URL)
	hc := srv.Client()
	hc.CheckRedirect = HTTPClient(nil).CheckRedirect
	c := &Client{Base: base, HTTP: hc, Tokens: StaticToken("t")}
	var rl *RateLimitError
	if err := c.RateLimitCheck(context.Background()); !errors.As(err, &rl) || rl.Until.Unix() != reset {
		t.Fatalf("rate limit: %v", err)
	}
	if _, err := c.RepoByName(context.Background(), "a/b"); err == nil || !strings.Contains(err.Error(), "redirect refused") {
		t.Fatalf("off-host redirect followed: %v", err)
	}
}

func TestAppInstallationToken(t *testing.T) {
	key, _ := rsa.GenerateKey(rand.Reader, 2048)
	pemKey := pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(key)})
	parsed, err := ParseAppKey(pemKey)
	if err != nil {
		t.Fatal(err)
	}
	mints := 0
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.URL.Path != "/app/installations/77/access_tokens" {
			w.WriteHeader(404)
			return
		}
		jwt := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		parts := strings.Split(jwt, ".")
		sum := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
		sig, _ := base64.RawURLEncoding.DecodeString(parts[2])
		claims, _ := base64.RawURLEncoding.DecodeString(parts[1])
		var c map[string]any
		_ = json.Unmarshal(claims, &c)
		if rsa.VerifyPKCS1v15(&key.PublicKey, crypto.SHA256, sum[:], sig) != nil || c["iss"] != "12" {
			w.WriteHeader(401)
			return
		}
		mints++
		_ = json.NewEncoder(w).Encode(map[string]any{"token": "ghs_installation", "expires_at": time.Now().Add(time.Hour)})
	}))
	defer srv.Close()
	base, _ := url.Parse(srv.URL)
	app := &AppInstallation{Base: base, HTTP: srv.Client(), AppID: 12, InstallationID: 77, Key: parsed}
	for range 2 {
		if tok, err := app.Token(context.Background()); err != nil || tok != "ghs_installation" {
			t.Fatalf("installation token: %q %v", tok, err)
		}
	}
	if mints != 1 {
		t.Fatalf("token not cached: %d mints", mints)
	}
	other := &AppInstallation{Base: base, HTTP: srv.Client(), AppID: 12, InstallationID: 78, Key: parsed}
	if _, err := other.Token(context.Background()); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("unknown installation: %v", err)
	}
	if _, err := ParseAppKey([]byte("not a key")); err == nil {
		t.Fatal("garbage key accepted")
	}
}

func jsonInt(n int64) string { b, _ := json.Marshal(n); return string(b) }

func mustAddr(t *testing.T, s string) netip.Addr {
	t.Helper()
	a, err := netip.ParseAddr(s)
	if err != nil {
		t.Fatal(err)
	}
	return a
}

func TestIssueKeysAreCapped(t *testing.T) {
	var b strings.Builder
	for i := 1; i <= 5000; i++ {
		b.WriteString("AB-" + jsonInt(int64(i)) + " ")
	}
	if got := IssueKeys(b.String(), "AB-1 AB-2"); len(got) != MaxIssueKeys || got[0] != "AB-1" {
		t.Fatalf("got %d keys", len(got))
	}
}

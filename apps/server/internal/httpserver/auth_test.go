package httpserver

import (
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"testing"
)

func TestBaseHeaders(t *testing.T) {
	for base, hsts := range map[string]string{"https://schoty.example.com": "max-age=31536000", "http://localhost:8080": ""} {
		u, _ := url.Parse(base)
		w := httptest.NewRecorder()
		baseHeaders(Security{BaseURL: u})(http.NotFoundHandler()).ServeHTTP(w, httptest.NewRequest("GET", "/api/v4/health", nil))
		if got := w.Header().Get("Strict-Transport-Security"); got != hsts {
			t.Errorf("%s: HSTS %q, want %q", base, got, hsts)
		}
		if got := w.Header().Get("X-Content-Type-Options"); got != "nosniff" {
			t.Errorf("%s: nosniff %q", base, got)
		}
	}
}

func TestClientIPHonorsOnlyTrustedProxies(t *testing.T) {
	sec := Security{TrustedProxies: []netip.Prefix{netip.MustParsePrefix("10.0.0.0/8")}}
	cases := []struct{ remote, xff, want string }{
		{"203.0.113.9:1234", "1.2.3.4", "203.0.113.9"},             // untrusted peer: header ignored
		{"10.0.0.2:1234", "1.2.3.4", "1.2.3.4"},                    // trusted proxy
		{"10.0.0.2:1234", "6.6.6.6, 1.2.3.4, 10.0.0.9", "1.2.3.4"}, // right-most untrusted hop wins
		{"10.0.0.2:1234", "garbage", "10.0.0.2"},
		{"[::ffff:203.0.113.9]:1", "", "203.0.113.9"},
	}
	for _, c := range cases {
		r := httptest.NewRequest("GET", "/", nil)
		r.RemoteAddr = c.remote
		if c.xff != "" {
			r.Header.Set("X-Forwarded-For", c.xff)
		}
		if got := sec.clientIP(r).String(); got != c.want {
			t.Errorf("%s + %q = %s, want %s", c.remote, c.xff, got, c.want)
		}
	}
}

// A proxy that adds its own header line must not let the client's line decide the address.
func TestClientIPReadsEveryForwardedForLine(t *testing.T) {
	sec := Security{TrustedProxies: []netip.Prefix{netip.MustParsePrefix("10.0.0.0/8")}}
	r := httptest.NewRequest("GET", "/", nil)
	r.RemoteAddr = "10.0.0.2:1234"
	r.Header.Add("X-Forwarded-For", "6.6.6.6") // supplied by the client
	r.Header.Add("X-Forwarded-For", "1.2.3.4") // appended by the proxy
	if got := sec.clientIP(r).String(); got != "1.2.3.4" {
		t.Fatalf("got %s, want the proxy-observed 1.2.3.4", got)
	}
}

func TestSeedHidden(t *testing.T) {
	for _, p := range []string{"/seed", "/seed/", "//seed", "/./seed"} {
		if !seedHidden(false, p) {
			t.Errorf("%s served while SCHOTY_SEED_UI is off", p)
		}
		if seedHidden(true, p) {
			t.Errorf("%s hidden while SCHOTY_SEED_UI is on", p)
		}
	}
	for _, p := range []string{"/", "/setup", "/seeds", "/seed/x", "/p/seed"} {
		if seedHidden(false, p) {
			t.Errorf("%s hidden, but it is not the seed page", p)
		}
	}
}

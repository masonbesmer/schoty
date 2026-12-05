package git

import (
	"encoding/pem"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"testing"
)

func TestPublicAddr(t *testing.T) {
	for _, s := range []string{"8.8.8.8", "1.1.1.1", "2606:4700::1111", "2a00:1450::1"} {
		if !PublicAddr(netip.MustParseAddr(s)) {
			t.Errorf("%s refused", s)
		}
	}
	for _, s := range []string{"0.0.0.0", "0.1.2.3", "10.0.0.1", "127.0.0.1", "169.254.169.254", "100.64.0.1", "192.0.0.8",
		"192.0.2.1", "192.88.99.1", "198.18.0.1", "198.51.100.7", "203.0.113.9", "240.0.0.1", "250.1.2.3", "255.255.255.255", "::", "::1", "::10.0.0.1", "::ffff:10.0.0.1",
		"100::1", "2001:db8::1", "fc00::1", "fd12::1", "fec0::1", "feff::1", "fe80::1", "64:ff9b::a00:1", "2002:a00:1::1", "2001::1"} {
		if PublicAddr(netip.MustParseAddr(s)) {
			t.Errorf("%s accepted", s)
		}
	}
}

// A private host needs both the operator's allowlist and, for a private CA, its roots.
func TestPrivateHostAndCA(t *testing.T) {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(204) }))
	defer srv.Close()
	u, _ := url.Parse(srv.URL)
	roots, err := LoadRoots(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: srv.Certificate().Raw}))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := HTTPClient(nil, roots).Get(srv.URL); !errors.Is(err, ErrNonPublic) {
		t.Fatalf("loopback without allowlist: %v", err)
	}
	if _, err := HTTPClient([]string{u.Hostname()}).Get(srv.URL); err == nil {
		t.Fatal("private CA without SCHOTY_GIT_CA_FILE must fail verification")
	}
	res, err := HTTPClient([]string{u.Hostname()}, roots).Get(srv.URL)
	if err != nil || res.StatusCode != 204 {
		t.Fatalf("allowlisted host with its CA: %v", err)
	}
	if _, err := LoadRoots([]byte("not pem")); err == nil {
		t.Fatal("a bundle without certificates is rejected")
	}
}

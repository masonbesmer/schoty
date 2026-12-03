package git

import (
	"encoding/pem"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
)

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

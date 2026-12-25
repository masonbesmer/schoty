//go:build integration

package httpserver_test

import (
	"compress/gzip"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"

	"schoty/internal/db/dbtest"
	"schoty/internal/httpserver"

	"github.com/google/uuid"
)

const token = "metrics-token-for-tests-0123456789"

func get(t *testing.T, srv *httptest.Server, path, auth string) (*http.Response, string) {
	t.Helper()
	req, _ := http.NewRequest(http.MethodGet, srv.URL+path, nil)
	if auth != "" {
		req.Header.Set("Authorization", "Bearer "+auth)
	}
	resp, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp, string(b)
}

func TestSystemEndpoints(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	h := httpserver.New(httpserver.Deps{Log: slog.New(slog.DiscardHandler), Pool: d.App, Version: "test", MetricsToken: token, Web: fstest.MapFS{}})
	srv := httptest.NewServer(h)
	defer srv.Close()

	resp, body := get(t, srv, "/api/v4/health", "")
	if resp.StatusCode != 200 || !strings.Contains(body, `"version":"test"`) || resp.Header.Get("X-Request-Id") == "" {
		t.Fatalf("health: %d %s", resp.StatusCode, body)
	}
	resp, body = get(t, srv, "/api/v4/ready", "")
	if resp.StatusCode != 200 || !strings.Contains(body, `"status":"ready"`) {
		t.Fatalf("ready: %d %s", resp.StatusCode, body)
	}

	resp, body = get(t, srv, "/api/v4/nope", "")
	var p struct{ Code, RequestId string }
	_ = json.Unmarshal([]byte(body), &p)
	if resp.StatusCode != 404 || resp.Header.Get("Content-Type") != "application/problem+json" || p.Code != "not_found" || p.RequestId != resp.Header.Get("X-Request-Id") {
		t.Fatalf("404: %d %s", resp.StatusCode, body)
	}
	// Schoty 4 serves /api/v4 only (ADR 0083, ADR 0182): old clients get 410, not a 404 or the web app.
	for _, path := range []string{"/api/v1/health", "/api/v1/orgs", "/api/v1/orgs/" + uuid.NewString() + "/issues",
		"/api/v2/health", "/api/v2/workspaces", "/api/v2/workspaces/" + uuid.NewString() + "/issues", "/api/v2/auth/oidc/callback"} {
		resp, body = get(t, srv, path, "")
		var gone struct{ Code, Title string }
		_ = json.Unmarshal([]byte(body), &gone)
		// The title holds for every later major version too (A01-4): no "Schoty 2".
		if resp.StatusCode != 410 || resp.Header.Get("Content-Type") != "application/problem+json" || gone.Code != "api_version_removed" ||
			gone.Title != "This server serves /api/v4 only; /api/v1 was removed in Schoty 2.0 and /api/v2 in Schoty 4.0. Update the app or client." {
			t.Fatalf("%s: %d %s", path, resp.StatusCode, body)
		}
	}
	if resp, _ = get(t, srv, "/board", ""); resp.StatusCode != 503 {
		t.Fatalf("web not built should be 503, got %d", resp.StatusCode)
	}

	if resp, _ = get(t, srv, "/metrics", ""); resp.StatusCode != 401 {
		t.Fatalf("metrics without token: %d", resp.StatusCode)
	}
	if resp, _ = get(t, srv, "/metrics", "wrong-token-wrong-token-wrong"); resp.StatusCode != 401 {
		t.Fatalf("metrics with wrong token: %d", resp.StatusCode)
	}
	resp, body = get(t, srv, "/metrics", token)
	if resp.StatusCode != 200 || !strings.Contains(body, `schoty_http_request_duration_seconds_count{method="GET",route="/api/v4/health",status="2xx"}`) ||
		!strings.Contains(body, "schoty_db_pool_connections") || strings.Contains(body, "/api/v4/nope") {
		t.Fatalf("metrics content unexpected:\n%s", body)
	}

	// Schema behind the binary => not ready.
	if _, err := d.Owner.Exec(context.Background(), `DELETE FROM goose_db_version WHERE version_id = (SELECT max(version_id) FROM goose_db_version)`); err != nil {
		t.Fatal(err)
	}
	if resp, body = get(t, srv, "/api/v4/ready", ""); resp.StatusCode != 503 || !strings.Contains(body, `"not_ready"`) {
		t.Fatalf("ready after schema rollback: %d %s", resp.StatusCode, body)
	}
}

func TestWebFallbackServesIndex(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	web := fstest.MapFS{"index.html": {Data: []byte("<!doctype html><title>Schoty</title>")}, "assets/app-abc.js": {Data: []byte("x")},
		"favicon.svg": {Data: []byte("<svg/>")}}
	srv := httptest.NewServer(httpserver.New(httpserver.Deps{Log: slog.New(slog.DiscardHandler), Pool: d.App, Web: web}))
	defer srv.Close()
	resp, body := get(t, srv, "/workspaces/a/board", "")
	if resp.StatusCode != 200 || !strings.Contains(body, "<title>Schoty</title>") || resp.Header.Get("Content-Security-Policy") == "" {
		t.Fatalf("spa fallback: %d %s", resp.StatusCode, body)
	}
	if resp, _ = get(t, srv, "/assets/app-abc.js", ""); !strings.Contains(resp.Header.Get("Cache-Control"), "immutable") {
		t.Fatal("hashed assets must be immutable-cached")
	}
	// Scripts and styles go out gzip-compressed to clients that accept it (A14-2).
	req, _ := http.NewRequest("GET", srv.URL+"/assets/app-abc.js", nil)
	req.Header.Set("Accept-Encoding", "br, gzip")
	zipped, err := (&http.Transport{DisableCompression: true}).RoundTrip(req)
	if err != nil {
		t.Fatal(err)
	}
	zr, err := gzip.NewReader(zipped.Body)
	if err != nil {
		t.Fatalf("not gzip: %v %v", err, zipped.Header)
	}
	plain, _ := io.ReadAll(zr)
	_ = zipped.Body.Close()
	if string(plain) != "x" || zipped.Header.Get("Content-Encoding") != "gzip" || zipped.Header.Get("Vary") != "Accept-Encoding" ||
		!strings.HasPrefix(zipped.Header.Get("Content-Type"), "text/javascript") || !strings.Contains(zipped.Header.Get("Cache-Control"), "immutable") {
		t.Fatalf("gzip asset: %q %v", plain, zipped.Header)
	}
	req.Header.Set("Accept-Encoding", "identity")
	if resp, err = (&http.Transport{DisableCompression: true}).RoundTrip(req); err != nil || resp.Header.Get("Content-Encoding") != "" {
		t.Fatalf("identity: %v %v", err, resp.Header)
	}
	_ = resp.Body.Close()
	// A chunk from before a deploy is gone: 404, never the page as JavaScript (QA A14-2).
	resp, body = get(t, srv, "/assets/Editor-oldhash123.js", "")
	if resp.StatusCode != 404 || strings.Contains(body, "<title>Schoty</title>") || strings.Contains(resp.Header.Get("Cache-Control"), "immutable") {
		t.Fatalf("missing asset: %d %q %s", resp.StatusCode, resp.Header.Get("Cache-Control"), body)
	}
	// Top-level files the app lacks are 404, not the page (QA A01-5); the icon it has is served.
	for _, p := range []string{"/robots.txt", "/favicon.ico", "/sitemap.xml"} {
		if resp, body = get(t, srv, p, ""); resp.StatusCode != 404 || strings.Contains(body, "<title>Schoty</title>") {
			t.Fatalf("%s: %d %s", p, resp.StatusCode, body)
		}
	}
	if resp, body = get(t, srv, "/favicon.svg", ""); resp.StatusCode != 200 || body != "<svg/>" {
		t.Fatalf("favicon: %d %s", resp.StatusCode, body)
	}
	// Traversal never escapes the embedded FS: rejected (400) or answered with index.html.
	resp, body = get(t, srv, "/../../etc/passwd", "")
	if strings.Contains(body, "root:") || (resp.StatusCode != 400 && !strings.Contains(body, "<title>Schoty</title>")) {
		t.Fatalf("traversal: %d %s", resp.StatusCode, body)
	}
}

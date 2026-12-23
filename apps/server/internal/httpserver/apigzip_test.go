package httpserver

import (
	"bytes"
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func serveCompressed(t *testing.T, method, path, accept string, h http.HandlerFunc) *http.Response {
	t.Helper()
	req := httptest.NewRequest(method, path, nil)
	if accept != "" {
		req.Header.Set("Accept-Encoding", accept)
	}
	rec := httptest.NewRecorder()
	compressAPI(h).ServeHTTP(rec, req)
	return rec.Result()
}

func jsonBody(size int) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("ETag", `"7"`)
		w.WriteHeader(http.StatusOK)
		// Several small writes, as encoding/json and the problem writer make.
		body := `{"items":"` + strings.Repeat("x", size) + `"}`
		for len(body) > 0 {
			n := min(100, len(body))
			_, _ = io.WriteString(w, body[:n])
			body = body[n:]
		}
	}
}

func readBody(t *testing.T, res *http.Response) string {
	t.Helper()
	var r io.Reader = res.Body
	if res.Header.Get("Content-Encoding") == "gzip" {
		zr, err := gzip.NewReader(res.Body)
		if err != nil {
			t.Fatal(err)
		}
		r = zr
	}
	b, err := io.ReadAll(r)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestCompressAPILargeJSONRead(t *testing.T) {
	for _, tc := range []struct{ method, path string }{{"GET", "/api/v4/workspaces/w/views"}, {"POST", "/api/v4/workspaces/w/issues/query"}} {
		res := serveCompressed(t, tc.method, tc.path, "gzip, deflate, br", jsonBody(20_000))
		if res.Header.Get("Content-Encoding") != "gzip" {
			t.Fatalf("%s %s: not compressed", tc.method, tc.path)
		}
		if res.Header.Get("ETag") != `"7"` || res.Header.Get("Vary") != "Accept-Encoding" || res.StatusCode != 200 {
			t.Fatalf("headers %v status %d", res.Header, res.StatusCode)
		}
		if got := readBody(t, res); got != `{"items":"`+strings.Repeat("x", 20_000)+`"}` {
			t.Fatalf("body changed: %d bytes", len(got))
		}
	}
}

func TestCompressAPILeavesOthersAlone(t *testing.T) {
	cases := []struct {
		name, method, path, accept string
		h                          http.HandlerFunc
	}{
		{"small body", "GET", "/api/v4/me", "gzip", jsonBody(10)},
		{"no gzip accepted", "GET", "/api/v4/me", "", jsonBody(20_000)},
		{"gzip refused", "GET", "/api/v4/me", "gzip;q=0", jsonBody(20_000)},
		// A write's response can hold a secret shown once (a new token): never compressed (BREACH).
		{"write", "POST", "/api/v4/me/tokens", "gzip", jsonBody(20_000)},
		{"binary", "GET", "/api/v4/workspaces/w/issues/i/attachments/a/content", "gzip", func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(bytes.Repeat([]byte{1}, 20_000))
		}},
		{"no content", "GET", "/api/v4/x", "gzip", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) }},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			res := serveCompressed(t, tc.method, tc.path, tc.accept, tc.h)
			if res.Header.Get("Content-Encoding") != "" {
				t.Fatal("compressed")
			}
			if tc.method == "POST" && res.Header.Get("Vary") != "" {
				t.Fatal("a response that never varies names Vary")
			}
		})
	}
}

func TestCompressAPISmallBodyKeepsStatusAndBody(t *testing.T) {
	res := serveCompressed(t, "GET", "/api/v4/x", "gzip", func(w http.ResponseWriter, r *http.Request) {
		problem(w, r, http.StatusNotFound, "not_found", "Not found.")
	})
	if res.StatusCode != http.StatusNotFound || !strings.Contains(readBody(t, res), `"not_found"`) {
		t.Fatalf("status %d", res.StatusCode)
	}
}

func TestCompressAPIImplicitStatusAndFlush(t *testing.T) {
	res := serveCompressed(t, "GET", "/api/v4/x", "gzip", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/csv; charset=utf-8")
		_, _ = io.WriteString(w, "a,b\n")
		http.NewResponseController(w).Flush() // a flush before the threshold sends what there is, uncompressed
		_, _ = io.WriteString(w, strings.Repeat("1,2\n", 1000))
	})
	if res.StatusCode != 200 || res.Header.Get("Content-Encoding") != "" || readBody(t, res) != "a,b\n"+strings.Repeat("1,2\n", 1000) {
		t.Fatalf("status %d encoding %q", res.StatusCode, res.Header.Get("Content-Encoding"))
	}
	res = serveCompressed(t, "GET", "/api/v4/x", "gzip", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/csv; charset=utf-8")
		_, _ = io.WriteString(w, strings.Repeat("1,2\n", 1000))
	})
	if res.StatusCode != 200 || res.Header.Get("Content-Encoding") != "gzip" || readBody(t, res) != strings.Repeat("1,2\n", 1000) {
		t.Fatalf("status %d encoding %q", res.StatusCode, res.Header.Get("Content-Encoding"))
	}
}

func BenchmarkCompressAPI(b *testing.B) {
	h := compressAPI(jsonBody(64_000))
	req := httptest.NewRequest("GET", "/api/v4/workspaces/w/me/dashboard", nil)
	req.Header.Set("Accept-Encoding", "gzip")
	b.ReportAllocs()
	for b.Loop() {
		h.ServeHTTP(httptest.NewRecorder(), req)
	}
}

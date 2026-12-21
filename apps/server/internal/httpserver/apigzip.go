package httpserver

import (
	"compress/gzip"
	"io"
	"mime"
	"net/http"
	"strings"
	"sync"
)

// apiGzipMinBytes is the smallest response body worth compressing: below it, gzip's header
// and the time spent cost more than the bytes saved.
const apiGzipMinBytes = 1024

// apiGzipTypes are the API's text responses; attachments and images keep their own encoding.
var apiGzipTypes = map[string]bool{"application/json": true, "application/problem+json": true, "text/csv": true,
	"text/markdown": true, "text/plain": true}

var apiGzipWriters = sync.Pool{New: func() any {
	zw, _ := gzip.NewWriterLevel(io.Discard, gzip.BestSpeed)
	return zw
}}

// apiGzipEligible reports whether a response may be compressed: reads only (GET, and the
// issue query that reads through POST). Responses that carry a secret once (new tokens,
// invites, setup and recovery codes) come from writes, so they are never compressed and a
// compression side channel (BREACH) has nothing to measure (ADR 0164).
func apiGzipEligible(r *http.Request) bool {
	return r.Method == http.MethodGet || r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/issues/query")
}

// compressAPI gzips large text responses of eligible API reads for clients that accept gzip.
// ETags are left as they are: they name the resource version (If-Match), not the bytes.
func compressAPI(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !apiGzipEligible(r) {
			next.ServeHTTP(w, r)
			return
		}
		w.Header().Add("Vary", "Accept-Encoding")
		if !acceptsGzip(r) {
			next.ServeHTTP(w, r)
			return
		}
		gw := &gzipResponse{ResponseWriter: w}
		next.ServeHTTP(gw, r)
		// Not deferred: after a panic the held response is dropped, so recoverer can still send its problem.
		gw.finish()
	})
}

// gzipResponse holds the start of a compressible body until it is large enough to compress
// (or the handler ends), then sends it either compressed or as it is.
type gzipResponse struct {
	http.ResponseWriter
	status  int
	pending bool // status held, body buffered, encoding not decided yet
	done    bool // headers sent
	buf     []byte
	zw      *gzip.Writer
}

func (g *gzipResponse) WriteHeader(code int) {
	if g.done || g.pending {
		return
	}
	h := g.Header()
	media, _, _ := mime.ParseMediaType(h.Get("Content-Type"))
	if code < 200 || code == http.StatusNoContent || code == http.StatusNotModified || h.Get("Content-Encoding") != "" || !apiGzipTypes[media] {
		g.done = true
		g.ResponseWriter.WriteHeader(code)
		return
	}
	g.status, g.pending = code, true
}

func (g *gzipResponse) Write(b []byte) (int, error) {
	if !g.done && !g.pending {
		g.WriteHeader(http.StatusOK)
	}
	switch {
	case g.zw != nil:
		return g.zw.Write(b)
	case g.done:
		return g.ResponseWriter.Write(b)
	}
	g.buf = append(g.buf, b...)
	if len(g.buf) < apiGzipMinBytes {
		return len(b), nil
	}
	h := g.Header()
	h.Set("Content-Encoding", "gzip")
	h.Del("Content-Length")
	g.pending, g.done = false, true
	g.ResponseWriter.WriteHeader(g.status)
	g.zw = apiGzipWriters.Get().(*gzip.Writer)
	g.zw.Reset(g.ResponseWriter)
	buffered := g.buf
	g.buf = nil
	if _, err := g.zw.Write(buffered); err != nil {
		return 0, err
	}
	return len(b), nil
}

// commitPlain sends a held status and buffered body without compression.
func (g *gzipResponse) commitPlain() {
	if !g.pending {
		return
	}
	g.pending, g.done = false, true
	g.ResponseWriter.WriteHeader(g.status)
	if len(g.buf) > 0 {
		_, _ = g.ResponseWriter.Write(g.buf)
		g.buf = nil
	}
}

func (g *gzipResponse) Flush() {
	if g.zw != nil {
		_ = g.zw.Flush()
	} else {
		g.commitPlain()
	}
	_ = http.NewResponseController(g.ResponseWriter).Flush()
}

func (g *gzipResponse) finish() {
	if g.zw != nil {
		_ = g.zw.Close()
		g.zw.Reset(io.Discard)
		apiGzipWriters.Put(g.zw)
		g.zw = nil
		return
	}
	g.commitPlain()
}

func (g *gzipResponse) Unwrap() http.ResponseWriter { return g.ResponseWriter }

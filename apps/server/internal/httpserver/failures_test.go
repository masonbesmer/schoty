package httpserver

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"schoty/internal/identity"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

func TestDBUnavailable(t *testing.T) {
	for err, want := range map[error]bool{
		&pgconn.PgError{Code: "57P01"}:                      true, // terminating connection due to administrator command
		&pgconn.PgError{Code: "08006"}:                      true,
		fmt.Errorf("q: %w", &pgconn.PgError{Code: "57P03"}): true,
		&pgconn.PgError{Code: "23505"}:                      false, // unique violation is the request's fault
		context.Canceled:                                    false,
		context.DeadlineExceeded:                            false,
		fmt.Errorf("plain"):                                 false,
	} {
		if got := dbUnavailable(err); got != want {
			t.Errorf("%v: %v, want %v", err, got, want)
		}
	}
}

// A database error caused by the client's cancel is the client leaving, not an outage (QA A07-11).
func TestClientGoneAfterCancel(t *testing.T) {
	canceled, cancel := context.WithCancel(t.Context())
	cancel()
	closed := fmt.Errorf("failed to deallocate cached statement(s): %w", errors.New("conn closed"))
	for _, c := range []struct {
		ctx  context.Context
		err  error
		want slog.Level
	}{
		{canceled, context.Canceled, slog.LevelDebug},
		{canceled, closed, slog.LevelDebug},
		{canceled, &pgconn.PgError{Code: "08006"}, slog.LevelDebug},
		{t.Context(), closed, slog.LevelError},
		{t.Context(), &pgconn.PgError{Code: "08006"}, slog.LevelWarn},
		{canceled, fmt.Errorf("plain"), slog.LevelError},
	} {
		if got := failureLevel(c.ctx, c.err); got != c.want {
			t.Errorf("%v (ctx %v): %v, want %v", c.err, c.ctx.Err(), got, c.want)
		}
	}
}

// A request the client gave up on is not a server error, and a credential lookup that
// failed because the database is unreachable is 503, not 401 (A09-1, A01-1).
func TestFailedRequestsWithoutDatabase(t *testing.T) {
	// Nothing listens on port 1: every connection attempt is refused.
	pool, err := pgxpool.New(t.Context(), "postgres://nobody:none@127.0.0.1:1/none?sslmode=disable&connect_timeout=2")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	var logs bytes.Buffer
	base, _ := url.Parse("http://schoty.test")
	h := New(Deps{Log: slog.New(slog.NewJSONHandler(&logs, &slog.HandlerOptions{Level: slog.LevelDebug})), Pool: pool,
		Identity: identity.New(pool), Sec: Security{BaseURL: base}})

	serve := func(ctx context.Context, method, path, body string, hdr map[string]string) *httptest.ResponseRecorder {
		req := httptest.NewRequestWithContext(ctx, method, path, strings.NewReader(body))
		for k, v := range hdr {
			req.Header.Set(k, v)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		return w
	}
	unavailable := func(name string, w *httptest.ResponseRecorder) {
		t.Helper()
		var pb struct{ Code, Title string }
		_ = json.Unmarshal(w.Body.Bytes(), &pb)
		if w.Code != 503 || w.Header().Get("Retry-After") == "" || w.Header().Get("Content-Type") != "application/problem+json" || pb.Code != "service_unavailable" {
			t.Errorf("%s: %d %q %q %s", name, w.Code, w.Header().Get("Retry-After"), w.Header().Get("Content-Type"), w.Body)
		}
	}
	cookie := map[string]string{"Cookie": "schoty_session=some-session-secret"}
	unavailable("session", serve(t.Context(), "GET", "/api/v4/me", "", cookie))
	unavailable("native token", serve(t.Context(), "GET", "/api/v4/workspaces", "", map[string]string{"Authorization": "Bearer some-access-token"}))
	unavailable("API token", serve(t.Context(), "GET", "/api/v4/workspaces", "", map[string]string{"Authorization": "Bearer schoty_pat_sometoken"}))
	unavailable("handler", serve(t.Context(), "GET", "/api/v4/instance", "", nil))
	unavailable("MCP", serve(t.Context(), "POST", "/mcp", `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}`,
		map[string]string{"Authorization": "Bearer schoty_pat_sometoken", "Content-Type": "application/json", "Accept": "application/json, text/event-stream"}))
	if w := serve(t.Context(), "GET", "/api/v4/health", "", cookie); w.Code != 200 {
		t.Errorf("health with a session cookie: %d", w.Code)
	}
	if strings.Contains(logs.String(), `"level":"ERROR"`) || !strings.Contains(logs.String(), `"level":"WARN","msg":"credential lookup"`) {
		t.Errorf("outage logs:\n%s", logs.String())
	}

	// The client has gone: 499 in the request log and the metrics, debug otherwise.
	logs.Reset()
	gone, cancel := context.WithCancel(t.Context())
	cancel()
	for _, path := range []string{"/api/v4/me", "/api/v4/instance"} {
		if w := serve(gone, "GET", path, "", cookie); w.Code != statusClientClosedRequest || w.Body.Len() != 0 {
			t.Errorf("%s after the client left: %d %s", path, w.Code, w.Body)
		}
	}
	if w := serve(gone, "GET", "/api/v4/instance", "", nil); w.Code != statusClientClosedRequest {
		t.Errorf("handler error after the client left: %d", w.Code)
	}
	if out := logs.String(); strings.Contains(out, `"level":"ERROR"`) || strings.Contains(out, `"level":"WARN"`) ||
		strings.Contains(out, `"status":500`) || !strings.Contains(out, `"status":499`) {
		t.Errorf("canceled request logs:\n%s", out)
	}
}

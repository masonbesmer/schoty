package httpserver

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5/pgconn"
)

// statusClientClosedRequest records a request whose client went away before it was
// answered (the code nginx uses). It is not a server error, in the log or in the metrics.
const statusClientClosedRequest = 499

// unavailableRetryAfter is the Retry-After, in seconds, of a 503 while the database is unreachable.
const unavailableRetryAfter = "5"

// clientGone reports whether err comes from the request's own context ending: the client
// closed the connection (a refetch replaced it, the tab closed) or the server is shutting
// down. Nobody is waiting for the answer. A database error that the cancel caused counts
// too: pgx closes the connection of a canceled query, and the query then fails with
// errors such as "failed to deallocate cached statement(s): conn closed" that do not wrap
// the context's error (QA A07-11).
func clientGone(ctx context.Context, err error) bool {
	if ctx.Err() == nil {
		return false
	}
	return errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) ||
		errors.Is(ctx.Err(), context.Canceled) && (dbUnavailable(err) || connClosed(err))
}

// connClosed reports a pgx error about a connection that was closed under the query.
func connClosed(err error) bool {
	return err != nil && strings.Contains(err.Error(), "conn closed")
}

// dbUnavailable reports whether err means the database could not be reached or dropped
// the connection (a restart, an upgrade, a failover), rather than a fault in the request.
func dbUnavailable(err error) bool {
	if err == nil || errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return false // context.DeadlineExceeded is also a net.Error
	}
	var connect *pgconn.ConnectError
	if errors.As(err, &connect) {
		return true
	}
	var pg *pgconn.PgError
	if errors.As(err, &pg) {
		// Class 08 connection exception; 57P01-57P03 shutdown and cannot connect now.
		return strings.HasPrefix(pg.Code, "08") || pg.Code == "57P01" || pg.Code == "57P02" || pg.Code == "57P03"
	}
	var netErr net.Error
	return errors.As(err, &netErr) || errors.Is(err, io.ErrUnexpectedEOF) || pgconn.SafeToRetry(err)
}

// failureLevel is the log level of an unexpected error: debug when the client has gone,
// warn while the database is unreachable (the operator sees it through /ready), error otherwise.
func failureLevel(ctx context.Context, err error) slog.Level {
	switch {
	case clientGone(ctx, err):
		return slog.LevelDebug
	case dbUnavailable(err):
		return slog.LevelWarn
	default:
		return slog.LevelError
	}
}

// serverError logs an unexpected error once and answers it: 499 without a body when the
// client has gone, 503 service_unavailable with Retry-After while the database is
// unreachable, 500 internal otherwise.
func serverError(log *slog.Logger, w http.ResponseWriter, r *http.Request, msg string, err error) {
	level := failureLevel(r.Context(), err)
	log.Log(r.Context(), level, msg, "err", err, "request_id", RequestID(r.Context()))
	switch level {
	case slog.LevelDebug:
		w.WriteHeader(statusClientClosedRequest)
	case slog.LevelWarn:
		serviceUnavailable(w, r)
	default:
		problem(w, r, http.StatusInternalServerError, "internal", "Internal error.")
	}
}

// serviceUnavailable answers 503 for a transient outage (docs/04).
func serviceUnavailable(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Retry-After", unavailableRetryAfter)
	problem(w, r, http.StatusServiceUnavailable, "service_unavailable", "Schoty is temporarily unavailable. Try again in a moment.")
}

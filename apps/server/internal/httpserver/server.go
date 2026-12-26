// Package httpserver assembles the HTTP surface: /api/v4 (generated strict handlers),
// /mcp (MCP over streamable HTTP), /metrics (bearer token), and the embedded web app. Cross-cutting middleware lives here.
package httpserver

import (
	"cmp"
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io/fs"
	"log/slog"
	"net/http"
	"path"
	"strconv"
	"strings"
	"time"

	"schoty/internal/api"
	"schoty/internal/attachment"
	"schoty/internal/backup"
	"schoty/internal/db"
	"schoty/internal/identity"
	"schoty/internal/outbox"
	"schoty/internal/push"
	"schoty/internal/ratelimit"
	"schoty/internal/realtime"
	"schoty/internal/tenancy"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/collectors"
	"github.com/prometheus/client_golang/prometheus/promhttp"
)

type Deps struct {
	Log          *slog.Logger
	Pool         *pgxpool.Pool
	Version      string
	MetricsToken string
	Web          fs.FS // built web app (index.html at root); nil if not built
	Identity     *identity.Service
	Sec          Security
	Attachments  *attachment.Store
	Backups      *backup.Admin         // nil disables the backup admin endpoints
	Git          *tenancy.GitConfig    // nil disables the GitHub integration
	AI           *tenancy.AIConfig     // nil disables model providers and AI assist
	Plugins      *tenancy.PluginConfig // nil (no master key) refuses plugin installs (V6-2)
	OIDCName     string                // provider display name for the login page
	// Hub receives staging wake-ups and holds presence. New creates one when nil.
	Hub *realtime.Hub
	// EventHeartbeat overrides the 20-second stream heartbeat (tests).
	EventHeartbeat time.Duration
	// Mail, when set, queues notification email for people who want it.
	Mail tenancy.Mailer
	// Push, when set, accepts device and Live Activity tokens and queues pushes (V5-3).
	Push *push.Sender
	// PublicBoards allows public boards on this instance (SCHOTY_PUBLIC_BOARDS, V6-1).
	PublicBoards bool
	// SeedUI serves the /seed page (SCHOTY_SEED_UI, ADR 0090); without it /seed is not found.
	SeedUI bool
	// ImportMaxBytes bounds an uploaded workspace archive; 0 means DefaultImportMaxBytes.
	ImportMaxBytes int64
	// CSVImportsPerMinute is each workspace's budget of CSV previews and imports; 0 means
	// csvImportsPerMinute (tests raise it).
	CSVImportsPerMinute int
	// AgentHeartbeat and AgentLease time the agent protocol; zero means 60 s and 3 min.
	AgentHeartbeat, AgentLease time.Duration
	// Shutdown is canceled when the server begins shutting down; long-lived MCP streams end
	// with it instead of holding Shutdown until its timeout. Nil means never.
	Shutdown context.Context
}

// New returns the root handler.
func New(d Deps) http.Handler {
	reg := prometheus.NewRegistry()
	reg.MustRegister(collectors.NewGoCollector(), collectors.NewProcessCollector(collectors.ProcessCollectorOpts{}))
	reqs := prometheus.NewHistogramVec(prometheus.HistogramOpts{
		Name: "schoty_http_request_duration_seconds", Help: "HTTP request latency by route pattern and status class.",
		Buckets: []float64{.005, .01, .025, .05, .1, .2, .5, 1, 2.5},
	}, []string{"method", "route", "status"})
	reg.MustRegister(reqs, poolCollector{d.Pool})
	if d.Hub == nil {
		d.Hub = realtime.NewHub(60 * time.Second)
	}
	// A revoked session or a disabled account ends its open streams now, not at the next heartbeat.
	if d.Identity != nil {
		d.Identity.OnSessionsEnded(d.Hub.NotifyUser)
	}
	ops := opsCollector{pool: d.Pool, hub: d.Hub, log: d.Log, push: d.Push}
	if d.Attachments != nil {
		ops.quotaBytes = d.Attachments.QuotaBytes
	}
	reg.MustRegister(ops)

	r := chi.NewRouter()
	r.Use(headAsGet, requestID, baseHeaders(d.Sec), recoverer(d.Log), accessLog(d.Log, reqs), authenticate(d.Log, d.Sec, d.Identity))

	service := tenancy.NewWithAttachments(d.Pool, d.Attachments)
	if d.Mail != nil {
		service.EnableEmail(d.Mail, d.Sec.BaseURL)
	}
	if d.Push != nil {
		service.EnablePush(d.Push)
	}
	if d.Git != nil {
		service.EnableGit(*d.Git)
	}
	if d.AI != nil {
		service.EnableAI(*d.AI)
	}
	if d.Plugins != nil {
		service.EnablePlugins(*d.Plugins)
	}
	if d.PublicBoards {
		service.EnablePublicBoards()
	}
	service.SetBaseURL(d.Sec.BaseURL)
	service.SetAgentLease(d.AgentHeartbeat, d.AgentLease)
	events, err := realtime.NewHandler(realtime.Handler{Log: d.Log, Hub: d.Hub, Delivery: outbox.NewDelivery(d.Pool), Tenancy: service,
		Identity: d.Identity, Origin: d.Sec.origin(), Principal: principalFrom, Heartbeat: d.EventHeartbeat})
	if err != nil {
		panic(err) // crypto/rand failure
	}
	r.Get("/api/v4/events", events.ServeHTTP)
	limits := newWebhookLimits()
	r.Post("/api/v4/workspaces/{workspace}/git/connections/{connection}/webhook", gitWebhook(service, limits))
	r.Post("/api/v4/workspaces/{workspace}/automations/{rule}/webhook", automationWebhook(service, limits))
	// ADR 0083, ADR 0182: /api/v1 and /api/v2 are gone, except the webhook URLs that Git providers and other
	// senders store outside Schoty.
	r.Post("/api/v2/workspaces/{workspace}/git/connections/{connection}/webhook", gitWebhook(service, limits))
	r.Post("/api/v2/workspaces/{workspace}/automations/{rule}/webhook", automationWebhook(service, limits))
	r.Post("/api/v1/orgs/{workspace}/git/connections/{connection}/webhook", gitWebhook(service, limits))
	r.Post("/api/v1/orgs/{workspace}/automations/{rule}/webhook", automationWebhook(service, limits))
	removed := func(w http.ResponseWriter, r *http.Request) {
		problem(w, r, http.StatusGone, "api_version_removed", removedAPITitle)
	}
	r.HandleFunc("/api/v1/*", removed)
	r.HandleFunc("/api/v2/*", removed)

	h := &handlers{Deps: d, tenancy: service}
	r.Handle("/mcp", mcpHandler(h))
	strict := api.NewStrictHandlerWithOptions(h, nil, api.StrictHTTPServerOptions{
		RequestErrorHandlerFunc: h.requestProblem,
		ResponseErrorHandlerFunc: func(w http.ResponseWriter, r *http.Request, err error) {
			serverError(d.Log, w, r, "handler error", err)
		},
	})
	// One limit for the public API and the public web pages (/p/…), per client address.
	publicLimit := ratelimit.New(publicBoardsPerMinute, time.Minute)
	r.Group(func(g chi.Router) {
		g.Use(compressAPI, admitToken, h.enforceTwoFactor, h.admitCaller) // run once the route is matched, before parameters are parsed
		// The last of these runs first, so checkInput reads a body already limited.
		api.HandlerWithOptions(strict, api.ChiServerOptions{BaseRouter: g, BaseURL: "/api/v4",
			Middlewares: []api.MiddlewareFunc{h.checkInput, limitJSONBody, limitRoutes(costlyReads, ratelimit.New(costlyReadsPerMinute, time.Minute)),
				limitRoutes(uploads, ratelimit.New(uploadsPerMinute, time.Minute)),
				h.limitCSVImports(ratelimit.New(cmp.Or(d.CSVImportsPerMinute, csvImportsPerMinute), time.Minute)), publicBoardHeaders(publicLimit)}, ErrorHandlerFunc: h.requestProblem})
	})
	h.inputs = operationInputs(r)
	r.NotFound(func(w http.ResponseWriter, req *http.Request) {
		if strings.HasPrefix(req.URL.Path, "/api/") {
			problem(w, req, 404, "not_found", "Not found.")
			return
		}
		if strings.HasPrefix(req.URL.Path, "/p/") {
			h.servePublicPage(w, req, publicLimit)
			return
		}
		if seedHidden(d.SeedUI, req.URL.Path) {
			problem(w, req, 404, "not_found", "Not found.")
			return
		}
		serveWeb(d.Web, w, req)
	})

	if d.MetricsToken != "" {
		metrics := promhttp.HandlerFor(reg, promhttp.HandlerOpts{})
		r.Get("/metrics", func(w http.ResponseWriter, req *http.Request) {
			got, _ := bearerToken(req)
			if subtle.ConstantTimeCompare([]byte(got), []byte(d.MetricsToken)) != 1 {
				w.Header().Set("WWW-Authenticate", `Bearer realm="metrics"`)
				problem(w, req, 401, "unauthenticated", "Metrics require a bearer token.")
				return
			}
			metrics.ServeHTTP(w, req)
		})
	}
	h.root = r
	return r
}

func limitJSONBody(next http.Handler) http.Handler {
	const maxBodyBytes = 1 << 20
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPut && chi.RouteContext(r.Context()).RoutePattern() == "/api/v4/workspaces/{workspace}/issues/{issue}/attachments/{attachment}/content" {
			if r.Header.Get("Content-Type") != "application/octet-stream" {
				problem(w, r, http.StatusUnsupportedMediaType, "unsupported_media_type", "Use application/octet-stream.")
				return
			}
			next.ServeHTTP(w, r)
			return
		}
		if r.Method == http.MethodPost && chi.RouteContext(r.Context()).RoutePattern() == "/api/v4/workspaces/import" {
			// The handler authorizes first and then applies SCHOTY_IMPORT_MAX_BYTES.
			if r.Header.Get("Content-Type") != "application/zip" {
				problem(w, r, http.StatusUnsupportedMediaType, "unsupported_media_type", "Use application/zip.")
				return
			}
			next.ServeHTTP(w, r)
			return
		}
		if pattern := chi.RouteContext(r.Context()).RoutePattern(); r.Method == http.MethodPost &&
			(pattern == "/api/v4/workspaces/{workspace}/projects/{project}/imports/csv" || pattern == "/api/v4/workspaces/{workspace}/projects/{project}/imports/csv/preview") {
			// The handler reports an oversized file as 413 csv_too_large (ADR 0058).
			r.Body = http.MaxBytesReader(w, r.Body, csvBodyMaxBytes)
			next.ServeHTTP(w, r)
			return
		}
		if r.Method == http.MethodPost && chi.RouteContext(r.Context()).RoutePattern() == "/api/v4/workspaces/{workspace}/views/{view}/background-image" {
			// The handler reports an oversized image as 413 background_image_too_large (ADR 0061).
			r.Body = http.MaxBytesReader(w, r.Body, backgroundBodyMaxBytes)
			next.ServeHTTP(w, r)
			return
		}
		if r.ContentLength > maxBodyBytes {
			bodyTooLarge(w, r)
			return
		}
		if r.Body != nil {
			r.Body = http.MaxBytesReader(w, r.Body, maxBodyBytes)
		}
		next.ServeHTTP(w, r)
	})
}

// costlyReads are operations whose one request can read thousands of issues (V5-6
// review, V56-3), audit pages (V6-3) and CSV export and import (V7-4); each caller may make
// costlyReadsPerMinute of each.
var costlyReads = map[string]bool{
	"GET /api/v4/workspaces/{workspace}/schedule":                                true,
	"GET /api/v4/workspaces/{workspace}/dashboards/{dashboard}/data":             true,
	"POST /api/v4/workspaces/{workspace}/issues/{issue}/reschedule-preview":      true,
	"GET /api/v4/workspaces/{workspace}/audit-events":                            true,
	"GET /api/v4/admin/audit-events":                                             true,
	"GET /api/v4/workspaces/{workspace}/views/{view}/export.csv":                 true,
	"POST /api/v4/workspaces/{workspace}/projects/{project}/imports/csv/preview": true,
	"POST /api/v4/workspaces/{workspace}/projects/{project}/imports/csv":         true,
}

const costlyReadsPerMinute = 60

// uploads write files to the attachment volume; each caller may make uploadsPerMinute
// of each (V9 FS-3). Unfinished reservations are also capped per uploader
// (tenancy.MaxPendingAttachments).
var uploads = map[string]bool{
	"POST /api/v4/workspaces/{workspace}/issues/{issue}/attachments/initiate":            true,
	"PUT /api/v4/workspaces/{workspace}/issues/{issue}/attachments/{attachment}/content": true,
	"POST /api/v4/workspaces/{workspace}/views/{view}/background-image":                  true,
}

const uploadsPerMinute = 60

// limitRoutes allows each signed-in caller limit's budget per minute on each of routes.
func limitRoutes(routes map[string]bool, limit *ratelimit.Limiter) api.MiddlewareFunc {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			route := r.Method + " " + chi.RouteContext(r.Context()).RoutePattern()
			if p, ok := principalFrom(r.Context()); ok && routes[route] && !limit.Allow(route+" "+p.UserID.String()) {
				w.Header().Set("Retry-After", "60")
				problem(w, r, http.StatusTooManyRequests, "rate_limited", "Too many requests. Try again in a minute.")
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

// csvImportsPerMinute is each workspace's budget of CSV previews and imports together
// (V7-8 review, V77-F5): each one holds the workspace's import lock and its rows' writes.
const csvImportsPerMinute = 6

// limitCSVImports counts CSV previews and imports per workspace, only for people who may import into
// the project, so others cannot use up its budget (they get the route's 404 or 403).
func (h *handlers) limitCSVImports(limit *ratelimit.Limiter) api.MiddlewareFunc {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			route := r.Method + " " + chi.RouteContext(r.Context()).RoutePattern()
			p, ok := principalFrom(r.Context())
			workspace, err := uuid.Parse(chi.URLParam(r, "workspace"))
			if !ok || err != nil || route != "POST /api/v4/workspaces/{workspace}/projects/{project}/imports/csv/preview" && route != "POST /api/v4/workspaces/{workspace}/projects/{project}/imports/csv" {
				next.ServeHTTP(w, r)
				return
			}
			project, _ := uuid.Parse(chi.URLParam(r, "project"))
			if err := h.tenancy.CheckPermission(r.Context(), p.UserID, workspace, project, tenancy.EditIssues); errors.Is(err, tenancy.ErrNotFound) || errors.Is(err, tenancy.ErrForbidden) {
				next.ServeHTTP(w, r)
				return
			} else if err != nil {
				serverError(h.Log, w, r, "csv import limit", err)
				return
			}
			if !limit.Allow(workspace.String()) {
				w.Header().Set("Retry-After", "60")
				problem(w, r, http.StatusTooManyRequests, "rate_limited", "Too many CSV previews and imports in this workspace. Try again in a minute.")
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

type handlers struct {
	Deps
	tenancy *tenancy.Service
	inputs  map[string]operationInput // what each route takes (checkInput)
	root    http.Handler              // the whole router, for the MCP settings tools (ADR 0201)
}

func (h *handlers) GetHealth(context.Context, api.GetHealthRequestObject) (api.GetHealthResponseObject, error) {
	return api.GetHealth200JSONResponse{Status: api.HealthStatusOk, Version: h.Version}, nil
}

func (h *handlers) GetReadiness(ctx context.Context, _ api.GetReadinessRequestObject) (api.GetReadinessResponseObject, error) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	dbOK := h.Pool.Ping(ctx) == nil
	v, err := db.SchemaVersion(ctx, h.Pool)
	migOK := dbOK && err == nil && v == db.LatestVersion()
	body := api.Readiness{Status: api.ReadinessStatusReady, Checks: []api.ReadinessCheck{{Name: api.Database, Ok: dbOK}, {Name: api.Migrations, Ok: migOK}}}
	if !dbOK || !migOK {
		body.Status = api.ReadinessStatusNotReady
		return api.GetReadiness503JSONResponse(body), nil
	}
	return api.GetReadiness200JSONResponse(body), nil
}

// --- middleware ---

type ctxKey struct{}

// RequestID returns the server-generated request id (client-supplied ids are ignored).
func RequestID(ctx context.Context) string {
	s, _ := ctx.Value(ctxKey{}).(string)
	return s
}

func requestID(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id := uuid.Must(uuid.NewV7()).String()
		w.Header().Set("X-Request-Id", id)
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), ctxKey{}, id)))
	})
}

// baseHeaders sets headers every response gets: nosniff, and HSTS when the instance is
// served over https (V9 FS-7, CL-1). A loopback http base URL gets no HSTS.
func baseHeaders(sec Security) func(http.Handler) http.Handler {
	hsts := sec.BaseURL != nil && sec.BaseURL.Scheme == "https"
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("X-Content-Type-Options", "nosniff")
			if hsts {
				w.Header().Set("Strict-Transport-Security", "max-age=31536000")
			}
			next.ServeHTTP(w, r)
		})
	}
}

type statusWriter struct {
	http.ResponseWriter
	status int
}

func (w *statusWriter) WriteHeader(code int) {
	if w.status == 0 {
		w.status = code
	}
	w.ResponseWriter.WriteHeader(code)
}

func (w *statusWriter) Write(b []byte) (int, error) {
	if w.status == 0 {
		w.status = 200
	}
	return w.ResponseWriter.Write(b)
}

func (w *statusWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

// accessLog logs method, route pattern (never raw path/query: may carry identifiers),
// status and duration, and records the latency metric with low-cardinality labels.
func accessLog(log *slog.Logger, h *prometheus.HistogramVec) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			start := time.Now()
			sw := &statusWriter{ResponseWriter: w}
			next.ServeHTTP(sw, r)
			route := "unmatched"
			if rc := chi.RouteContext(r.Context()); rc != nil && rc.RoutePattern() != "" {
				route = rc.RoutePattern()
			}
			if sw.status == 0 {
				sw.status = 200
			}
			d := time.Since(start)
			h.WithLabelValues(r.Method, route, strconv.Itoa(sw.status/100)+"xx").Observe(d.Seconds())
			log.LogAttrs(r.Context(), slog.LevelInfo, "request", slog.String("request_id", RequestID(r.Context())),
				slog.String("method", r.Method), slog.String("route", route), slog.Int("status", sw.status), slog.Duration("duration", d))
		})
	}
}

func recoverer(log *slog.Logger) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			defer func() {
				if v := recover(); v != nil {
					if v == http.ErrAbortHandler {
						panic(v)
					}
					log.Error("panic", "request_id", RequestID(r.Context()), "panic", v)
					problem(w, r, 500, "internal", "Internal error.")
				}
			}()
			next.ServeHTTP(w, r)
		})
	}
}

func problem(w http.ResponseWriter, r *http.Request, status int, code, title string) {
	w.Header().Set("Content-Type", "application/problem+json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(api.Problem{Type: "about:blank", Title: title, Status: int32(status), Code: code, RequestId: RequestID(r.Context())})
}

// seedHidden reports whether a request is for the /seed page while SCHOTY_SEED_UI is off (ADR 0090): the page is then
// not found, rather than the web app's own "Page not found".
func seedHidden(enabled bool, p string) bool {
	return !enabled && strings.TrimSuffix(path.Clean("/"+p), "/") == "/seed"
}

// serveWeb serves built assets and falls back to index.html for client routes. A missing
// hashed asset is not a client route: a tab opened before a deploy asks for chunks that no
// longer exist and must get 404, not the page as JavaScript (QA A14-2).
func serveWeb(web fs.FS, w http.ResponseWriter, r *http.Request) {
	if web == nil || (r.Method != http.MethodGet && r.Method != http.MethodHead) {
		problem(w, r, 404, "not_found", "Not found.")
		return
	}
	if _, err := fs.Stat(web, "index.html"); err != nil {
		problem(w, r, 503, "web_not_built", "Web app not built into this binary.")
		return
	}
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Content-Security-Policy", "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
	name := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
	if f, err := fs.Stat(web, name); name == "" || err != nil || f.IsDir() {
		// Client routes have no file extension at the top level: /robots.txt, /favicon.ico and
		// the like are files the app does not have, not pages (QA A01-5).
		if strings.HasPrefix(name, "assets/") || (!strings.Contains(name, "/") && path.Ext(name) != "") {
			w.Header().Set("Cache-Control", "no-cache")
			problem(w, r, http.StatusNotFound, "not_found", "Not found.")
			return
		}
		if w.Header().Get("Cache-Control") == "" {
			w.Header().Set("Cache-Control", "no-cache")
		}
		http.ServeFileFS(w, r, web, "index.html")
		return
	}
	if strings.HasPrefix(name, "assets/") {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable") // hashed filenames
		if serveGzip(web, w, r, name) {
			return
		}
	}
	http.ServeFileFS(w, r, web, name)
}

// poolCollector exposes pgxpool stats without per-query labels.
type poolCollector struct{ pool *pgxpool.Pool }

var (
	poolTotal    = prometheus.NewDesc("schoty_db_pool_connections", "Connections in the pool by state.", []string{"state"}, nil)
	poolAcquires = prometheus.NewDesc("schoty_db_pool_acquire_total", "Total connection acquires.", nil, nil)
	poolWait     = prometheus.NewDesc("schoty_db_pool_acquire_wait_seconds_total", "Total time waiting to acquire.", nil, nil)
)

func (poolCollector) Describe(ch chan<- *prometheus.Desc) {
	ch <- poolTotal
	ch <- poolAcquires
	ch <- poolWait
}

func (c poolCollector) Collect(ch chan<- prometheus.Metric) {
	if c.pool == nil {
		return
	}
	s := c.pool.Stat()
	ch <- prometheus.MustNewConstMetric(poolTotal, prometheus.GaugeValue, float64(s.IdleConns()), "idle")
	ch <- prometheus.MustNewConstMetric(poolTotal, prometheus.GaugeValue, float64(s.AcquiredConns()), "acquired")
	ch <- prometheus.MustNewConstMetric(poolAcquires, prometheus.CounterValue, float64(s.AcquireCount()))
	ch <- prometheus.MustNewConstMetric(poolWait, prometheus.CounterValue, s.AcquireDuration().Seconds())
}

// removedAPITitle answers every request under an API path this server no longer serves (ADR 0083, ADR 0182).
const removedAPITitle = "This server serves /api/v4 only; /api/v1 was removed in Schoty 2.0 and /api/v2 in Schoty 4.0. Update the app or client."

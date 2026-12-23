package httpserver

import (
	"context"
	"errors"
	"net/http"
	"net/netip"
	"strings"

	"schoty/internal/api"
	"schoty/internal/identity"
	"schoty/internal/ratelimit"
	"schoty/internal/tenancy"

	"github.com/go-chi/chi/v5"
)

// Public boards (V6-1, ADR 0052).

const publicBoardsPerMinute = 60

// isPublicBoard matches the anonymous public board routes, which never read credentials.
func isPublicBoard(r *http.Request) bool {
	return strings.HasPrefix(r.URL.Path, "/api/v4/public/")
}

// publicBoardHeaders sets the public response headers (the handler replaces X-Robots-Tag
// for indexable publications) and allows publicBoardsPerMinute requests per client address
// (X-Forwarded-For only from trusted proxies). Request logs show the route pattern, so the
// token or slug never reaches them.
func publicBoardHeaders(limit *ratelimit.Limiter) api.MiddlewareFunc {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if !strings.HasPrefix(chi.RouteContext(r.Context()).RoutePattern(), "/api/v4/public/") {
				next.ServeHTTP(w, r)
				return
			}
			h := w.Header()
			h.Set("Cache-Control", "no-store")
			h.Set("X-Robots-Tag", "noindex, nofollow")
			h.Set("Referrer-Policy", "no-referrer")
			h.Set("X-Content-Type-Options", "nosniff")
			h.Set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
			if !limit.Allow("public " + clientKey(metaFrom(r.Context()).IP)) {
				h.Set("Retry-After", "60")
				problem(w, r, http.StatusTooManyRequests, "rate_limited", "Too many requests. Try again in a minute.")
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

// clientKey is the rate-limit key for an address: IPv6 clients by their /64, which one
// client usually controls whole.
func clientKey(ip netip.Addr) string {
	if ip.Is6() {
		prefix, _ := ip.Prefix(64)
		return prefix.String()
	}
	return ip.String()
}

func (h *handlers) publicationProblem(ctx context.Context, err error) (int, api.Problem) {
	var issues tenancy.PublicationIssuesError
	switch {
	case errors.Is(err, tenancy.ErrPublicBoardsDisabled):
		return 409, h.prob(ctx, 409, "public_boards_disabled", "Public boards are not enabled on this server.")
	case errors.As(err, &issues):
		fields := make([]api.FieldError, len(issues.IDs))
		for i, id := range issues.IDs {
			fields[i] = api.FieldError{Field: "issueIds", Code: "not_publishable", Message: new(id.String())}
		}
		return 422, h.prob(ctx, 422, "invalid_publication", "These issues are not in this project or are trashed.", fields...)
	case errors.Is(err, tenancy.ErrInvalidPublication):
		return 422, h.prob(ctx, 422, "invalid_publication", "Provide a name, a layout, distinct fields (status for a board), up to 500 issues of this project that are not trashed, and a slug of 3 to 40 lowercase letters, digits or hyphens.")
	case errors.Is(err, tenancy.ErrSlugTaken):
		return 409, h.prob(ctx, 409, "slug_taken", "That slug is already in use.")
	case errors.Is(err, tenancy.ErrVersionStale):
		return 412, h.prob(ctx, 412, "stale_version", "The publication changed since it was loaded. Load it again, then repeat the change.")
	case errors.Is(err, tenancy.ErrVersionMissing):
		return 428, h.prob(ctx, 428, "version_required", "Send the publication's current ETag in If-Match.")
	}
	return h.tenancyProblem(ctx, err)
}

// publicationCall checks the session (recently authenticated when recent is set), runs
// fn and maps errors.
func publicationCall[T any](h *handlers, ctx context.Context, recent bool, fn func(p identity.Principal) (T, error), fail func(int, api.Problem) T) (T, error) {
	signed := h.signedIn
	if recent {
		signed = h.recentlySignedIn
	}
	p, pr, code := signed(ctx)
	if pr != nil {
		return fail(code, *pr), nil
	}
	out, err := fn(p)
	if code, pb := h.publicationProblem(ctx, err); code != 0 {
		return fail(code, pb), nil
	} else if err != nil {
		var zero T
		return zero, err
	}
	return out, nil
}

func (h *handlers) publicURL(token string) string {
	return h.Sec.BaseURL.String() + "/p/" + token
}

func (h *handlers) ListPublications(ctx context.Context, req api.ListPublicationsRequestObject) (api.ListPublicationsResponseObject, error) {
	return publicationCall(h, ctx, false, func(p identity.Principal) (api.ListPublicationsResponseObject, error) {
		page, err := h.tenancy.ListPublications(ctx, p.UserID, req.Workspace, req.Project, req.Params.Cursor, pageLimit(req.Params.Limit))
		return api.ListPublications200JSONResponse(page), err
	}, func(code int, p api.Problem) api.ListPublicationsResponseObject {
		return api.ListPublicationsdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: p}
	})
}

func (h *handlers) CreatePublication(ctx context.Context, req api.CreatePublicationRequestObject) (api.CreatePublicationResponseObject, error) {
	return publicationCall(h, ctx, true, func(p identity.Principal) (api.CreatePublicationResponseObject, error) {
		row, token, err := h.tenancy.CreatePublication(ctx, p.UserID, req.Workspace, req.Project, tenancyMeta(ctx), *req.Body)
		return api.CreatePublication201JSONResponse{Body: api.PublicationCreated{Publication: row, Url: h.publicURL(token)},
			Headers: api.CreatePublication201ResponseHeaders{ETag: versionTag(row.Version)}}, err
	}, func(code int, p api.Problem) api.CreatePublicationResponseObject {
		return api.CreatePublicationdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: p}
	})
}

func (h *handlers) GetPublication(ctx context.Context, req api.GetPublicationRequestObject) (api.GetPublicationResponseObject, error) {
	return publicationCall(h, ctx, false, func(p identity.Principal) (api.GetPublicationResponseObject, error) {
		row, err := h.tenancy.GetPublication(ctx, p.UserID, req.Workspace, req.Project, req.Publication)
		return api.GetPublication200JSONResponse{Body: row, Headers: api.GetPublication200ResponseHeaders{ETag: versionTag(row.Version)}}, err
	}, func(code int, p api.Problem) api.GetPublicationResponseObject {
		return api.GetPublicationdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: p}
	})
}

func (h *handlers) UpdatePublication(ctx context.Context, req api.UpdatePublicationRequestObject) (api.UpdatePublicationResponseObject, error) {
	return publicationCall(h, ctx, false, func(p identity.Principal) (api.UpdatePublicationResponseObject, error) {
		if req.Body.Active == nil {
			// Required on replace (A10-6): a change that leaves it out must not republish a revoked board.
			return api.UpdatePublicationdefaultApplicationProblemPlusJSONResponse{StatusCode: 422, Body: h.prob(ctx, 422, "invalid_publication",
				"Send active: true to keep the public URLs working, or false to revoke them.", api.FieldError{Field: "active", Code: "required"})}, nil
		}
		in := api.PublicationInput(*req.Body)
		row, err := h.tenancy.ChangePublication(ctx, p.UserID, req.Workspace, req.Project, req.Publication, tenancyMeta(ctx), req.Params.IfMatch, &in,
			h.Identity.RequireRecentAuth(p))
		return api.UpdatePublication200JSONResponse{Body: row, Headers: api.UpdatePublication200ResponseHeaders{ETag: versionTag(row.Version)}}, err
	}, func(code int, p api.Problem) api.UpdatePublicationResponseObject {
		return api.UpdatePublicationdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: p}
	})
}

func (h *handlers) DeletePublication(ctx context.Context, req api.DeletePublicationRequestObject) (api.DeletePublicationResponseObject, error) {
	return publicationCall(h, ctx, false, func(p identity.Principal) (api.DeletePublicationResponseObject, error) {
		_, err := h.tenancy.ChangePublication(ctx, p.UserID, req.Workspace, req.Project, req.Publication, tenancyMeta(ctx), req.Params.IfMatch, nil, nil)
		return api.DeletePublication204Response{}, err
	}, func(code int, p api.Problem) api.DeletePublicationResponseObject {
		return api.DeletePublicationdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: p}
	})
}

func (h *handlers) RotatePublicationToken(ctx context.Context, req api.RotatePublicationTokenRequestObject) (api.RotatePublicationTokenResponseObject, error) {
	return publicationCall(h, ctx, true, func(p identity.Principal) (api.RotatePublicationTokenResponseObject, error) {
		row, token, err := h.tenancy.RotatePublicationToken(ctx, p.UserID, req.Workspace, req.Project, req.Publication, tenancyMeta(ctx), req.Params.IfMatch)
		return api.RotatePublicationToken200JSONResponse{Body: api.PublicationCreated{Publication: row, Url: h.publicURL(token)},
			Headers: api.RotatePublicationToken200ResponseHeaders{ETag: versionTag(row.Version)}}, err
	}, func(code int, p api.Problem) api.RotatePublicationTokenResponseObject {
		return api.RotatePublicationTokendefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: p}
	})
}

// publicBoard answers 404 for every failure that is not a server error, so the public
// routes reveal nothing about why a board is unavailable.
func (h *handlers) publicBoard(ctx context.Context, token, slug string) (api.PublicBoard, *string, *api.Problem, error) {
	notFound := h.prob(ctx, 404, "not_found", "Not found.")
	if !h.PublicBoards {
		return api.PublicBoard{}, nil, &notFound, nil
	}
	board, indexable, err := h.tenancy.PublicBoard(ctx, token, slug)
	if errors.Is(err, tenancy.ErrNotFound) {
		return board, nil, &notFound, nil
	} else if err != nil {
		return board, nil, nil, err
	}
	var robots *string
	if indexable {
		robots = new("all")
	}
	return board, robots, nil, nil
}

// publicPagePath returns the token or slug of a public board web page (/p/{token},
// /p/s/{slug}); ok is false for any other path under /p/.
func publicPagePath(p string) (token, slug string, ok bool) {
	rest := strings.TrimPrefix(p, "/p/")
	if s, isSlug := strings.CutPrefix(rest, "s/"); isSlug {
		return "", s, s != "" && !strings.Contains(s, "/")
	}
	return rest, "", rest != "" && !strings.Contains(rest, "/")
}

// servePublicPage serves the app shell for /p/… pages (ADR 0052): not stored, no
// referrer, a rate limit of publicBoardsPerMinute, and noindex unless the path names a live indexable
// publication (the same lookup and rechecks as the public API).
func (h *handlers) servePublicPage(w http.ResponseWriter, r *http.Request, limit *ratelimit.Limiter) {
	header := w.Header()
	header.Set("Cache-Control", "no-store")
	header.Set("X-Robots-Tag", "noindex, nofollow")
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		serveWeb(h.Web, w, r)
		return
	}
	// Its own budget (ADR 0181): with the API's, one view of a board counted twice.
	if !limit.Allow("public page " + clientKey(metaFrom(r.Context()).IP)) {
		header.Set("Retry-After", "60")
		// The shell still loads, so a person who gets here can go on to the board.
		serveWeb(h.Web, &fixedStatus{ResponseWriter: w, status: http.StatusTooManyRequests}, r)
		return
	}
	if token, slug, ok := publicPagePath(r.URL.Path); ok && h.PublicBoards {
		indexable, err := h.tenancy.PublicBoardIndexable(r.Context(), token, slug)
		if err != nil && !errors.Is(err, tenancy.ErrNotFound) {
			h.Log.Log(r.Context(), failureLevel(r.Context(), err), "public page lookup", "err", err, "request_id", RequestID(r.Context()))
		} else if indexable {
			header.Del("X-Robots-Tag")
		}
	}
	serveWeb(h.Web, w, r)
}

// fixedStatus replaces a 200 answer with status.
type fixedStatus struct {
	http.ResponseWriter
	status int
	wrote  bool
}

func (w *fixedStatus) WriteHeader(code int) {
	if w.wrote {
		return
	}
	w.wrote = true
	if code == http.StatusOK {
		code = w.status
	}
	w.ResponseWriter.WriteHeader(code)
}

func (w *fixedStatus) Write(b []byte) (int, error) {
	w.WriteHeader(http.StatusOK)
	return w.ResponseWriter.Write(b)
}

func (h *handlers) GetPublicBoard(ctx context.Context, req api.GetPublicBoardRequestObject) (api.GetPublicBoardResponseObject, error) {
	board, robots, pr, err := h.publicBoard(ctx, req.Token, "")
	if pr != nil {
		return api.GetPublicBoarddefaultApplicationProblemPlusJSONResponse{StatusCode: 404, Body: *pr}, nil
	}
	return api.GetPublicBoard200JSONResponse{Body: board, Headers: api.GetPublicBoard200ResponseHeaders{XRobotsTag: robots}}, err
}

func (h *handlers) GetPublicBoardBySlug(ctx context.Context, req api.GetPublicBoardBySlugRequestObject) (api.GetPublicBoardBySlugResponseObject, error) {
	board, robots, pr, err := h.publicBoard(ctx, "", req.Slug)
	if pr != nil {
		return api.GetPublicBoardBySlugdefaultApplicationProblemPlusJSONResponse{StatusCode: 404, Body: *pr}, nil
	}
	return api.GetPublicBoardBySlug200JSONResponse{Body: board, Headers: api.GetPublicBoardBySlug200ResponseHeaders{XRobotsTag: robots}}, err
}

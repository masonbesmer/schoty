package httpserver

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/netip"
	"time"

	"schoty/internal/api"
	"schoty/internal/git"
	"schoty/internal/git/github"
	"schoty/internal/identity"
	"schoty/internal/tenancy"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

// gitProblem maps tenancy and Git errors; ok is false for unexpected errors.
func (h *handlers) gitProblem(ctx context.Context, err error) (int, api.Problem, bool) {
	if code, pb := h.tenancyProblem(ctx, err); code != 0 {
		return code, pb, true
	}
	var rl tenancy.GitRateLimited
	var field tenancy.GitFieldError
	var none tenancy.GitHostUnreachable
	switch {
	case errors.As(err, &field):
		return 422, h.prob(ctx, 422, "validation_failed", field.Message, api.FieldError{Field: field.Field, Code: field.Code, Message: &field.Message}), true
	case errors.As(err, &none):
		msg := "Schoty can’t reach " + none.Host + ". Check the address, and that this server can connect to it."
		return 422, h.prob(ctx, 422, "git_host_unreachable", msg, api.FieldError{Field: "baseUrl", Code: "unreachable", Message: &msg}), true
	case errors.As(err, &rl):
		return 503, h.prob(ctx, 503, "git_rate_limited", "The Git host asked Schoty to wait. Try again after "+rl.Until.UTC().Format("15:04 UTC")+"."), true
	case errors.Is(err, tenancy.ErrGitUnavailable):
		return 409, h.prob(ctx, 409, "git_unavailable", "The Git integration is not configured on this server."), true
	case errors.Is(err, git.ErrBranchTemplate):
		msg := "Use {key} in the branch name template, with only {key}, {title} and {type} as placeholders."
		return 422, h.prob(ctx, 422, "invalid_branch_template", msg, api.FieldError{Field: "branchTemplate", Code: "invalid", Message: &msg}), true
	case errors.Is(err, tenancy.ErrGitInvalid), errors.Is(err, git.ErrBadBaseURL):
		return 422, h.prob(ctx, 422, "validation_failed", "Check the connection settings: a name, https API URL, and either a token or (GitHub only) an app id, installation id, and RSA private key."), true
	case errors.Is(err, tenancy.ErrGitLinkTarget):
		msg := "Give exactly one of pullRequest and commit."
		return 422, h.prob(ctx, 422, "validation_failed", msg, api.FieldError{Field: "pullRequest", Code: "one_of", Message: &msg},
			api.FieldError{Field: "commit", Code: "one_of", Message: &msg}), true
	case errors.Is(err, tenancy.ErrGitCredential):
		return 422, h.prob(ctx, 422, "git_credential_rejected", "The Git host rejected the credential."), true
	case errors.Is(err, tenancy.ErrGitHostRefused):
		return 422, h.prob(ctx, 422, "git_host_not_allowed", "The host resolves to a private address. The server operator can allow it with SCHOTY_GIT_PRIVATE_HOSTS."), true
	case errors.Is(err, tenancy.ErrGitTLS):
		return 422, h.prob(ctx, 422, "git_tls_untrusted", "The host's certificate is not trusted. The server operator can add its CA with SCHOTY_GIT_CA_FILE."), true
	case errors.Is(err, tenancy.ErrGitRemote):
		return 404, h.prob(ctx, 404, "git_remote_not_found", "Not found on the Git host, or this connection cannot read it."), true
	case errors.Is(err, tenancy.ErrGitUnmapped):
		return 422, h.prob(ctx, 422, "git_repository_unmapped", "That repository is not mapped to this issue's project."), true
	case errors.Is(err, tenancy.ErrGitExists):
		return 409, h.prob(ctx, 409, "git_repository_exists", "That repository was already added."), true
	case errors.Is(err, tenancy.ErrGitRefreshBusy):
		retryAfterMinute(ctx)
		return 429, h.prob(ctx, 429, "rate_limited", "Too many refreshes. Try again in a minute."), true
	case errors.Is(err, tenancy.ErrGitBranchDisabled):
		return 409, h.prob(ctx, 409, "git_branch_creation_disabled", "Branch creation is not turned on for this repository's connection."), true
	case errors.Is(err, git.ErrExists):
		return 409, h.prob(ctx, 409, "git_branch_exists", "A branch with that name already exists."), true
	case errors.Is(err, git.ErrBranchName):
		return 422, h.prob(ctx, 422, "git_branch_invalid", "Use letters, digits, '.', '_', '-', and '/' (no '..', no leading '-' or '/', no trailing '/', '.', or '.lock'), at most 100 characters."), true
	case errors.Is(err, tenancy.ErrGitPaused):
		return 409, h.prob(ctx, 409, "git_connection_paused", "The connection is paused. An administrator can resume it."), true
	}
	return 0, api.Problem{}, false
}

// gitCall runs fn for a signed-in principal and maps errors.
func gitCall[T any](h *handlers, ctx context.Context, recent bool, fn func(identity.Principal) (T, error), fail func(int, api.Problem) T) (T, error) {
	signed := h.signedIn
	if recent {
		signed = h.recentlySignedIn
	}
	p, pr, code := signed(ctx)
	if pr != nil {
		return fail(code, *pr), nil
	}
	out, err := fn(p)
	if err != nil {
		if code, pb, ok := h.gitProblem(ctx, err); ok {
			return fail(code, pb), nil
		}
		var zero T
		return zero, err
	}
	return out, nil
}

func (h *handlers) ListGitConnections(ctx context.Context, req api.ListGitConnectionsRequestObject) (api.ListGitConnectionsResponseObject, error) {
	return gitCall(h, ctx, false, func(p identity.Principal) (api.ListGitConnectionsResponseObject, error) {
		items, err := h.tenancy.ListGitConnections(ctx, p.UserID, req.Workspace)
		return api.ListGitConnections200JSONResponse{Items: nonNil(items)}, err
	}, func(c int, pb api.Problem) api.ListGitConnectionsResponseObject {
		return api.ListGitConnectionsdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) CreateGitConnection(ctx context.Context, req api.CreateGitConnectionRequestObject) (api.CreateGitConnectionResponseObject, error) {
	return gitCall(h, ctx, true, func(p identity.Principal) (api.CreateGitConnectionResponseObject, error) {
		c, secret, err := h.tenancy.CreateGitConnection(ctx, p.UserID, req.Workspace, tenancyMeta(ctx), *req.Body)
		return api.CreateGitConnection201JSONResponse{Connection: c, WebhookSecret: secret}, err
	}, func(c int, pb api.Problem) api.CreateGitConnectionResponseObject {
		return api.CreateGitConnectiondefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) UpdateGitConnection(ctx context.Context, req api.UpdateGitConnectionRequestObject) (api.UpdateGitConnectionResponseObject, error) {
	// Credentials and turning on writes to the host need recent authentication.
	recent := req.Body.Token != nil || req.Body.PrivateKey != nil || req.Body.BranchCreation != nil && *req.Body.BranchCreation
	return gitCall(h, ctx, recent, func(p identity.Principal) (api.UpdateGitConnectionResponseObject, error) {
		c, err := h.tenancy.UpdateGitConnection(ctx, p.UserID, req.Workspace, req.Connection, tenancyMeta(ctx), *req.Body)
		return api.UpdateGitConnection200JSONResponse(c), err
	}, func(c int, pb api.Problem) api.UpdateGitConnectionResponseObject {
		return api.UpdateGitConnectiondefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) DeleteGitConnection(ctx context.Context, req api.DeleteGitConnectionRequestObject) (api.DeleteGitConnectionResponseObject, error) {
	return gitCall(h, ctx, true, func(p identity.Principal) (api.DeleteGitConnectionResponseObject, error) {
		return api.DeleteGitConnection204Response{}, h.tenancy.DeleteGitConnection(ctx, p.UserID, req.Workspace, req.Connection, tenancyMeta(ctx))
	}, func(c int, pb api.Problem) api.DeleteGitConnectionResponseObject {
		return api.DeleteGitConnectiondefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) ListGitRepositories(ctx context.Context, req api.ListGitRepositoriesRequestObject) (api.ListGitRepositoriesResponseObject, error) {
	return gitCall(h, ctx, false, func(p identity.Principal) (api.ListGitRepositoriesResponseObject, error) {
		items, err := h.tenancy.ListGitRepositories(ctx, p.UserID, req.Workspace)
		return api.ListGitRepositories200JSONResponse{Items: nonNil(items)}, err
	}, func(c int, pb api.Problem) api.ListGitRepositoriesResponseObject {
		return api.ListGitRepositoriesdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) AddGitRepository(ctx context.Context, req api.AddGitRepositoryRequestObject) (api.AddGitRepositoryResponseObject, error) {
	return gitCall(h, ctx, false, func(p identity.Principal) (api.AddGitRepositoryResponseObject, error) {
		r, err := h.tenancy.AddGitRepository(ctx, p.UserID, req.Workspace, tenancyMeta(ctx), *req.Body)
		return api.AddGitRepository201JSONResponse(r), err
	}, func(c int, pb api.Problem) api.AddGitRepositoryResponseObject {
		return api.AddGitRepositorydefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) RemoveGitRepository(ctx context.Context, req api.RemoveGitRepositoryRequestObject) (api.RemoveGitRepositoryResponseObject, error) {
	return gitCall(h, ctx, false, func(p identity.Principal) (api.RemoveGitRepositoryResponseObject, error) {
		return api.RemoveGitRepository204Response{}, h.tenancy.RemoveGitRepository(ctx, p.UserID, req.Workspace, req.Repository, tenancyMeta(ctx))
	}, func(c int, pb api.Problem) api.RemoveGitRepositoryResponseObject {
		return api.RemoveGitRepositorydefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) ListProjectRepositories(ctx context.Context, req api.ListProjectRepositoriesRequestObject) (api.ListProjectRepositoriesResponseObject, error) {
	return gitCall(h, ctx, false, func(p identity.Principal) (api.ListProjectRepositoriesResponseObject, error) {
		items, err := h.tenancy.ListProjectRepositories(ctx, p.UserID, req.Workspace, req.Project)
		return api.ListProjectRepositories200JSONResponse{Items: nonNil(items)}, err
	}, func(c int, pb api.Problem) api.ListProjectRepositoriesResponseObject {
		return api.ListProjectRepositoriesdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) MapProjectRepository(ctx context.Context, req api.MapProjectRepositoryRequestObject) (api.MapProjectRepositoryResponseObject, error) {
	return gitCall(h, ctx, false, func(p identity.Principal) (api.MapProjectRepositoryResponseObject, error) {
		return api.MapProjectRepository204Response{}, h.tenancy.SetProjectRepository(ctx, p.UserID, req.Workspace, req.Project, req.Repository, tenancyMeta(ctx), true)
	}, func(c int, pb api.Problem) api.MapProjectRepositoryResponseObject {
		return api.MapProjectRepositorydefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) UnmapProjectRepository(ctx context.Context, req api.UnmapProjectRepositoryRequestObject) (api.UnmapProjectRepositoryResponseObject, error) {
	return gitCall(h, ctx, false, func(p identity.Principal) (api.UnmapProjectRepositoryResponseObject, error) {
		return api.UnmapProjectRepository204Response{}, h.tenancy.SetProjectRepository(ctx, p.UserID, req.Workspace, req.Project, req.Repository, tenancyMeta(ctx), false)
	}, func(c int, pb api.Problem) api.UnmapProjectRepositoryResponseObject {
		return api.UnmapProjectRepositorydefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) ListIssueGitLinks(ctx context.Context, req api.ListIssueGitLinksRequestObject) (api.ListIssueGitLinksResponseObject, error) {
	return gitCall(h, ctx, false, func(p identity.Principal) (api.ListIssueGitLinksResponseObject, error) {
		items, err := h.tenancy.ListIssueGitLinks(ctx, p.UserID, req.Workspace, req.Issue)
		return api.ListIssueGitLinks200JSONResponse{Items: nonNil(items)}, err
	}, func(c int, pb api.Problem) api.ListIssueGitLinksResponseObject {
		return api.ListIssueGitLinksdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) CreateIssueGitLink(ctx context.Context, req api.CreateIssueGitLinkRequestObject) (api.CreateIssueGitLinkResponseObject, error) {
	return gitCall(h, ctx, false, func(p identity.Principal) (api.CreateIssueGitLinkResponseObject, error) {
		l, err := h.tenancy.CreateIssueGitLink(ctx, p.UserID, req.Workspace, req.Issue, tenancyMeta(ctx), *req.Body)
		return api.CreateIssueGitLink201JSONResponse(l), err
	}, func(c int, pb api.Problem) api.CreateIssueGitLinkResponseObject {
		return api.CreateIssueGitLinkdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) RefreshIssueGitLinks(ctx context.Context, req api.RefreshIssueGitLinksRequestObject) (api.RefreshIssueGitLinksResponseObject, error) {
	return gitCall(h, ctx, false, func(p identity.Principal) (api.RefreshIssueGitLinksResponseObject, error) {
		items, err := h.tenancy.RefreshIssueGitLinks(ctx, p.UserID, req.Workspace, req.Issue)
		return api.RefreshIssueGitLinks200JSONResponse{Items: nonNil(items)}, err
	}, func(c int, pb api.Problem) api.RefreshIssueGitLinksResponseObject {
		return api.RefreshIssueGitLinksdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) DeleteIssueGitLink(ctx context.Context, req api.DeleteIssueGitLinkRequestObject) (api.DeleteIssueGitLinkResponseObject, error) {
	return gitCall(h, ctx, false, func(p identity.Principal) (api.DeleteIssueGitLinkResponseObject, error) {
		return api.DeleteIssueGitLink204Response{}, h.tenancy.DeleteIssueGitLink(ctx, p.UserID, req.Workspace, req.Issue, req.Link, tenancyMeta(ctx))
	}, func(c int, pb api.Problem) api.DeleteIssueGitLinkResponseObject {
		return api.DeleteIssueGitLinkdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) SuggestIssueGitBranch(ctx context.Context, req api.SuggestIssueGitBranchRequestObject) (api.SuggestIssueGitBranchResponseObject, error) {
	return gitCall(h, ctx, false, func(p identity.Principal) (api.SuggestIssueGitBranchResponseObject, error) {
		out, err := h.tenancy.SuggestIssueGitBranch(ctx, p.UserID, req.Workspace, req.Issue, req.Params.RepositoryId)
		return api.SuggestIssueGitBranch200JSONResponse(out), err
	}, func(c int, pb api.Problem) api.SuggestIssueGitBranchResponseObject {
		return api.SuggestIssueGitBranchdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) CreateIssueGitBranch(ctx context.Context, req api.CreateIssueGitBranchRequestObject) (api.CreateIssueGitBranchResponseObject, error) {
	return gitCall(h, ctx, false, func(p identity.Principal) (api.CreateIssueGitBranchResponseObject, error) {
		l, err := h.tenancy.CreateIssueGitBranch(ctx, p.UserID, req.Workspace, req.Issue, tenancyMeta(ctx), *req.Body)
		return api.CreateIssueGitBranch201JSONResponse(l), err
	}, func(c int, pb api.Problem) api.CreateIssueGitBranchResponseObject {
		return api.CreateIssueGitBranchdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func nonNil[T any](s []T) []T {
	if s == nil {
		return []T{}
	}
	return s
}

// Webhook limits: failed verifications per client address (cheap rejection before any
// database work), and accepted deliveries per connection (bounds the work a leaked secret
// can cause; polling repairs anything dropped).
type webhookLimits struct{ failures, accepted *identity.Limiter }

func newWebhookLimits() webhookLimits {
	return webhookLimits{failures: identity.NewLimiter(30, time.Minute), accepted: identity.NewLimiter(600, time.Minute)}
}

// limitKey groups IPv6 clients by /64, the smallest block one host usually controls.
func limitKey(ip netip.Addr) string {
	if ip.Is6() && !ip.Is4In6() {
		p, _ := ip.Prefix(64)
		return p.String()
	}
	return ip.Unmap().String()
}

// gitWebhook receives GitHub and GitLab deliveries. It is authenticated only by the HMAC
// signature (never by session), so it is outside the generated client API.
func gitWebhook(service *tenancy.Service, limits webhookLimits) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ip := limitKey(metaFrom(r.Context()).IP)
		if limits.failures.Blocked(ip) {
			w.Header().Set("Retry-After", "60")
			problem(w, r, http.StatusTooManyRequests, "rate_limited", "Too many failed deliveries. Try again in a minute.")
			return
		}
		workspace, err1 := uuid.Parse(chi.URLParam(r, "workspace"))
		conn, err2 := uuid.Parse(chi.URLParam(r, "connection"))
		if err1 != nil || err2 != nil {
			limits.failures.Allow(ip)
			problem(w, r, 404, "not_found", "Not found.")
			return
		}
		// Only verified deliveries count against the connection, so unsigned traffic
		// cannot crowd out GitHub's.
		if limits.accepted.Blocked(conn.String()) {
			w.Header().Set("Retry-After", "60")
			problem(w, r, http.StatusTooManyRequests, "rate_limited", "Too many deliveries for this connection.")
			return
		}
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, github.MaxPayloadBytes))
		if err != nil {
			limits.failures.Allow(ip)
			problem(w, r, http.StatusRequestEntityTooLarge, "body_too_large", "The request body is too large.")
			return
		}
		switch err := service.HandleGitWebhook(r.Context(), workspace, conn, r.Header, body); {
		case err == nil:
			limits.accepted.Allow(conn.String())
			w.WriteHeader(http.StatusAccepted)
		case errors.Is(err, tenancy.ErrNotFound), errors.Is(err, tenancy.ErrWebhookSignature):
			// Unknown connection and bad signature look the same to the sender.
			limits.failures.Allow(ip)
			problem(w, r, 401, "invalid_signature", "Signature verification failed.")
		case errors.Is(err, tenancy.ErrWebhookMalformed):
			limits.failures.Allow(ip)
			problem(w, r, 400, "bad_request", "Malformed delivery.")
		default:
			problem(w, r, 500, "internal", "Internal error.")
		}
	}
}

package httpserver

import (
	"context"
	"errors"
	"strings"

	"schoty/internal/api"
	"schoty/internal/identity"
	"schoty/internal/plugin"
	"schoty/internal/tenancy"

	"github.com/google/uuid"
)

// Plugins (V6-2, ADR 0053).

func (h *handlers) pluginProblem(ctx context.Context, err error) (int, api.Problem) {
	var fe *plugin.FieldError
	switch {
	case errors.As(err, &fe):
		code, title := "invalid_manifest", "The plugin manifest is invalid."
		if strings.HasPrefix(fe.Field, "config") && !strings.HasPrefix(fe.Field, "configSchema") {
			code, title = "invalid_config", "The configuration does not match the plugin's configSchema."
		} else if fe.Field == "grant" || fe.Field == "projects" {
			code, title = "invalid_plugin_grant", "Grant viewer or contributor on up to 100 distinct, unarchived projects of this workspace."
		}
		return 422, h.prob(ctx, 422, code, title, api.FieldError{Field: fe.Field, Code: fe.Code})
	case errors.Is(err, tenancy.ErrEndpointNotAllowed):
		return 422, h.prob(ctx, 422, "endpoint_not_allowed", "The endpoint is a private address that SCHOTY_PLUGIN_PRIVATE_HOSTS does not list.",
			api.FieldError{Field: "endpoint", Code: "not_allowed"})
	case errors.Is(err, tenancy.ErrReviewMismatch):
		return 422, h.prob(ctx, 422, "review_mismatch", "Send back exactly the manifest's scopes and events.")
	case errors.Is(err, tenancy.ErrPluginsUnavailable):
		return 409, h.prob(ctx, 409, "plugins_unavailable", "Plugins need the instance master key (SCHOTY_MASTER_KEY_FILE).")
	case errors.Is(err, tenancy.ErrPluginInstalled):
		return 409, h.prob(ctx, 409, "plugin_installed", "This plugin is already installed. Uninstall it first.")
	case errors.Is(err, tenancy.ErrPluginOutdated):
		return 409, h.prob(ctx, 409, "plugin_outdated", "This plugin was built for Schoty 1. Uninstall it and install a version for Schoty 2.")
	case errors.Is(err, tenancy.ErrPluginDisabled):
		return 409, h.prob(ctx, 409, "plugin_disabled", "Enable the plugin first.")
	case errors.Is(err, tenancy.ErrPluginTokenRequired):
		return 403, h.prob(ctx, 403, "plugin_token_required", "Only a plugin install's own API token can call this.")
	}
	return h.tenancyProblem(ctx, err)
}

// pluginCall runs fn for a signed-in principal (recently authenticated when recent is
// set; never an API token, which admitToken refuses on these routes) and maps errors.
func pluginCall[T any](h *handlers, ctx context.Context, recent bool, fn func(identity.Principal) (T, error), fail func(int, api.Problem) T) (T, error) {
	signed := h.signedIn
	if recent {
		signed = h.recentlySignedIn
	}
	p, pr, code := signed(ctx)
	if pr != nil {
		return fail(code, *pr), nil
	}
	out, err := fn(p)
	if code, pb := h.pluginProblem(ctx, err); code != 0 {
		return fail(code, pb), nil
	} else if err != nil {
		var zero T
		return zero, err
	}
	return out, nil
}

func (h *handlers) ReviewPlugin(ctx context.Context, req api.ReviewPluginRequestObject) (api.ReviewPluginResponseObject, error) {
	return pluginCall(h, ctx, false, func(p identity.Principal) (api.ReviewPluginResponseObject, error) {
		review, err := h.tenancy.ReviewPlugin(ctx, p.UserID, req.Workspace, req.Body.Manifest)
		return api.ReviewPlugin200JSONResponse(review), err
	}, func(c int, pb api.Problem) api.ReviewPluginResponseObject {
		return api.ReviewPlugindefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) ListPlugins(ctx context.Context, req api.ListPluginsRequestObject) (api.ListPluginsResponseObject, error) {
	return pluginCall(h, ctx, false, func(p identity.Principal) (api.ListPluginsResponseObject, error) {
		items, err := h.tenancy.ListPlugins(ctx, p.UserID, req.Workspace)
		return api.ListPlugins200JSONResponse{Items: items}, err
	}, func(c int, pb api.Problem) api.ListPluginsResponseObject {
		return api.ListPluginsdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) InstallPlugin(ctx context.Context, req api.InstallPluginRequestObject) (api.InstallPluginResponseObject, error) {
	return pluginCall(h, ctx, true, func(p identity.Principal) (api.InstallPluginResponseObject, error) {
		install, token, secret, err := h.tenancy.InstallPlugin(ctx, p.UserID, req.Workspace, tenancyMeta(ctx), *req.Body)
		return api.InstallPlugin201JSONResponse{Body: api.PluginInstallCreated{Install: install, Token: token, WebhookSecret: secret},
			Headers: api.InstallPlugin201ResponseHeaders{ETag: versionTag(install.Version)}}, err
	}, func(c int, pb api.Problem) api.InstallPluginResponseObject {
		return api.InstallPlugindefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) GetPluginSelf(ctx context.Context, req api.GetPluginSelfRequestObject) (api.GetPluginSelfResponseObject, error) {
	return pluginCall(h, ctx, false, func(p identity.Principal) (api.GetPluginSelfResponseObject, error) {
		if p.TokenID == uuid.Nil {
			return nil, tenancy.ErrPluginTokenRequired
		}
		self, err := h.tenancy.PluginSelf(ctx, p.UserID, req.Workspace, p.TokenID)
		return api.GetPluginSelf200JSONResponse(self), err
	}, func(c int, pb api.Problem) api.GetPluginSelfResponseObject {
		return api.GetPluginSelfdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) GetPlugin(ctx context.Context, req api.GetPluginRequestObject) (api.GetPluginResponseObject, error) {
	return pluginCall(h, ctx, false, func(p identity.Principal) (api.GetPluginResponseObject, error) {
		install, err := h.tenancy.GetPlugin(ctx, p.UserID, req.Workspace, req.Install)
		return api.GetPlugin200JSONResponse{Body: install, Headers: api.GetPlugin200ResponseHeaders{ETag: versionTag(install.Version)}}, err
	}, func(c int, pb api.Problem) api.GetPluginResponseObject {
		return api.GetPlugindefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) UpdatePlugin(ctx context.Context, req api.UpdatePluginRequestObject) (api.UpdatePluginResponseObject, error) {
	return pluginCall(h, ctx, true, func(p identity.Principal) (api.UpdatePluginResponseObject, error) {
		install, err := h.tenancy.UpdatePlugin(ctx, p.UserID, req.Workspace, req.Install, tenancyMeta(ctx), req.Params.IfMatch, *req.Body)
		return api.UpdatePlugin200JSONResponse{Body: install, Headers: api.UpdatePlugin200ResponseHeaders{ETag: versionTag(install.Version)}}, err
	}, func(c int, pb api.Problem) api.UpdatePluginResponseObject {
		return api.UpdatePlugindefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) UninstallPlugin(ctx context.Context, req api.UninstallPluginRequestObject) (api.UninstallPluginResponseObject, error) {
	return pluginCall(h, ctx, true, func(p identity.Principal) (api.UninstallPluginResponseObject, error) {
		return api.UninstallPlugin204Response{}, h.tenancy.UninstallPlugin(ctx, p.UserID, req.Workspace, req.Install, tenancyMeta(ctx), req.Params.IfMatch)
	}, func(c int, pb api.Problem) api.UninstallPluginResponseObject {
		return api.UninstallPlugindefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) RotatePluginSecret(ctx context.Context, req api.RotatePluginSecretRequestObject) (api.RotatePluginSecretResponseObject, error) {
	return pluginCall(h, ctx, true, func(p identity.Principal) (api.RotatePluginSecretResponseObject, error) {
		install, secret, err := h.tenancy.RotatePluginSecret(ctx, p.UserID, req.Workspace, req.Install, tenancyMeta(ctx), req.Params.IfMatch)
		return api.RotatePluginSecret200JSONResponse{Body: api.PluginSecret{Install: install, WebhookSecret: secret},
			Headers: api.RotatePluginSecret200ResponseHeaders{ETag: versionTag(install.Version)}}, err
	}, func(c int, pb api.Problem) api.RotatePluginSecretResponseObject {
		return api.RotatePluginSecretdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) PingPlugin(ctx context.Context, req api.PingPluginRequestObject) (api.PingPluginResponseObject, error) {
	return pluginCall(h, ctx, false, func(p identity.Principal) (api.PingPluginResponseObject, error) {
		delivery, err := h.tenancy.PingPlugin(ctx, p.UserID, req.Workspace, req.Install)
		return api.PingPlugin202JSONResponse(delivery), err
	}, func(c int, pb api.Problem) api.PingPluginResponseObject {
		return api.PingPlugindefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) ListPluginDeliveries(ctx context.Context, req api.ListPluginDeliveriesRequestObject) (api.ListPluginDeliveriesResponseObject, error) {
	return pluginCall(h, ctx, false, func(p identity.Principal) (api.ListPluginDeliveriesResponseObject, error) {
		items, err := h.tenancy.ListPluginDeliveries(ctx, p.UserID, req.Workspace, req.Install)
		return api.ListPluginDeliveries200JSONResponse{Items: items}, err
	}, func(c int, pb api.Problem) api.ListPluginDeliveriesResponseObject {
		return api.ListPluginDeliveriesdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) ListIssuePluginLinks(ctx context.Context, req api.ListIssuePluginLinksRequestObject) (api.ListIssuePluginLinksResponseObject, error) {
	return pluginCall(h, ctx, false, func(p identity.Principal) (api.ListIssuePluginLinksResponseObject, error) {
		items, err := h.tenancy.PluginIssueLinks(ctx, p.UserID, req.Workspace, req.Issue)
		return api.ListIssuePluginLinks200JSONResponse{Items: items}, err
	}, func(c int, pb api.Problem) api.ListIssuePluginLinksResponseObject {
		return api.ListIssuePluginLinksdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

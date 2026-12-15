package httpserver

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"

	"schoty/internal/api"
	"schoty/internal/automation"
	"schoty/internal/tenancy"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

// definitionOf converts between the generated and the domain definition through JSON,
// which both describe.
func definitionOf(in api.AutomationDefinition) (automation.Definition, error) {
	var d automation.Definition
	raw, err := json.Marshal(in)
	if err != nil {
		return d, err
	}
	return d, json.Unmarshal(raw, &d)
}

func apiDefinition(d automation.Definition) api.AutomationDefinition {
	var out api.AutomationDefinition
	raw, _ := json.Marshal(d)
	_ = json.Unmarshal(raw, &out)
	if out.Nodes == nil {
		out.Nodes = []api.AutomationNode{}
	}
	if out.Edges == nil {
		out.Edges = []api.AutomationEdge{}
	}
	return out
}

func problemsValue(p automation.Problems) []api.AutomationProblem {
	out := make([]api.AutomationProblem, len(p))
	for i, x := range p {
		out[i] = api.AutomationProblem{Message: x.Message}
		if x.NodeID != "" {
			id := x.NodeID
			out[i].NodeId = &id
		}
	}
	return out
}

func ruleValue(workspace uuid.UUID, r tenancy.AutomationRule) api.AutomationRule {
	v := api.AutomationRule{Id: r.ID, ProjectId: r.ProjectID, Name: r.Name, Enabled: r.Enabled, Draft: apiDefinition(r.Draft),
		DraftProblems: problemsValue(r.DraftProblems), PublishedVersion: r.PublishedVersion, OwnerId: r.OwnerID, RunAs: r.RunAs, NextRunAt: r.NextRunAt,
		HasWebhookSecret: r.HasSecret, SkippedRuns: r.SkippedRuns, CreatedAt: r.CreatedAt, UpdatedAt: r.UpdatedAt, Version: r.Version}
	if r.DisabledReason != nil {
		reason := api.AutomationRuleDisabledReason(*r.DisabledReason)
		v.DisabledReason = &reason
	}
	if r.LastSkipReason != nil {
		reason := api.AutomationRuleLastSkipReason(*r.LastSkipReason)
		v.LastSkipReason = &reason
	}
	if r.Published != nil {
		p := apiDefinition(*r.Published)
		v.Published = &p
		if r.Published.Trigger.Type == automation.Webhook {
			path := "/api/v2/workspaces/" + workspace.String() + "/automations/" + r.ID.String() + "/webhook"
			v.WebhookPath = &path
		}
	}
	return v
}

func runValue(r tenancy.AutomationRunRow) api.AutomationRun {
	v := api.AutomationRun{Id: r.ID, RuleId: r.RuleID, RuleVersion: r.RuleVersion, TriggerType: r.TriggerType, IssueId: r.IssueID, IssueKey: r.IssueKey,
		Status: api.AutomationRunStatus(r.Status), Depth: r.Depth, CausationRunId: r.CausationRun, Error: r.Error, CreatedAt: r.CreatedAt,
		FinishedAt: r.FinishedAt, Steps: make([]api.AutomationStep, len(r.Steps))}
	for i, s := range r.Steps {
		v.Steps[i] = api.AutomationStep{NodeId: s.NodeID, Status: api.AutomationStepStatus(s.Status), Outcome: s.Outcome, Attempts: s.Attempts,
			Error: s.Error, ScheduledAt: s.ScheduledAt, FinishedAt: s.FinishedAt}
	}
	return v
}

// automationCall runs fn for a signed-in principal and maps errors.
func automationCall[T any](h *handlers, ctx context.Context, fn func(uuid.UUID) (T, error), fail func(int, api.Problem) T) (T, error) {
	p, pr, code := h.signedIn(ctx)
	if pr != nil {
		return fail(code, *pr), nil
	}
	out, err := fn(p.UserID)
	var problems automation.Problems
	switch {
	case err == nil:
		return out, nil
	case errors.As(err, &problems):
		fields := make([]api.FieldError, len(problems))
		for i, x := range problems {
			fields[i] = api.FieldError{Field: "draft." + x.NodeID, Code: "invalid", Message: &x.Message}
		}
		return fail(422, h.prob(ctx, 422, "automation_invalid", "The rule has problems; fix them before publishing.", fields...)), nil
	case errors.Is(err, automation.ErrSchema):
		return fail(422, h.prob(ctx, 422, "automation_unsupported", "Only schemaVersion 1 definitions are supported.")), nil
	case errors.Is(err, tenancy.ErrAutomationUnpublished):
		return fail(409, h.prob(ctx, 409, "automation_unpublished", "Publish the rule first.")), nil
	case errors.Is(err, tenancy.ErrAutomationSecrets):
		return fail(409, h.prob(ctx, 409, "automation_webhooks_unavailable", "Webhooks need the instance master key (SCHOTY_MASTER_KEY_FILE).")), nil
	case errors.Is(err, tenancy.ErrAutomationRunState):
		return fail(409, h.prob(ctx, 409, "automation_run_state", "The run is not in a state that allows this.")), nil
	}
	if code, pb := h.fieldsProblem(ctx, err, "Check the automation fields."); code != 0 {
		return fail(code, pb), nil
	}
	var zero T
	return zero, err
}

func (h *handlers) ListAutomations(ctx context.Context, req api.ListAutomationsRequestObject) (api.ListAutomationsResponseObject, error) {
	return automationCall(h, ctx, func(user uuid.UUID) (api.ListAutomationsResponseObject, error) {
		rows, err := h.tenancy.ListAutomations(ctx, user, req.Workspace, req.Project)
		items := make([]api.AutomationRule, len(rows))
		for i, r := range rows {
			items[i] = ruleValue(req.Workspace, r)
		}
		return api.ListAutomations200JSONResponse{Items: items}, err
	}, func(c int, pb api.Problem) api.ListAutomationsResponseObject {
		return api.ListAutomationsdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) CreateAutomation(ctx context.Context, req api.CreateAutomationRequestObject) (api.CreateAutomationResponseObject, error) {
	return automationCall(h, ctx, func(user uuid.UUID) (api.CreateAutomationResponseObject, error) {
		d, err := definitionOf(req.Body.Draft)
		if err != nil {
			return nil, err
		}
		r, err := h.tenancy.CreateAutomation(ctx, user, req.Workspace, req.Project, tenancyMeta(ctx), req.Body.Name, d, req.Body.RunAs)
		return api.CreateAutomation201JSONResponse{Body: ruleValue(req.Workspace, r), Headers: api.CreateAutomation201ResponseHeaders{ETag: versionTag(r.Version)}}, err
	}, func(c int, pb api.Problem) api.CreateAutomationResponseObject {
		return api.CreateAutomationdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) GetAutomation(ctx context.Context, req api.GetAutomationRequestObject) (api.GetAutomationResponseObject, error) {
	return automationCall(h, ctx, func(user uuid.UUID) (api.GetAutomationResponseObject, error) {
		r, err := h.tenancy.GetAutomation(ctx, user, req.Workspace, req.Project, req.Automation)
		return api.GetAutomation200JSONResponse{Body: ruleValue(req.Workspace, r), Headers: api.GetAutomation200ResponseHeaders{ETag: versionTag(r.Version)}}, err
	}, func(c int, pb api.Problem) api.GetAutomationResponseObject {
		return api.GetAutomationdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) UpdateAutomation(ctx context.Context, req api.UpdateAutomationRequestObject) (api.UpdateAutomationResponseObject, error) {
	return automationCall(h, ctx, func(user uuid.UUID) (api.UpdateAutomationResponseObject, error) {
		d, err := definitionOf(req.Body.Draft)
		if err != nil {
			return nil, err
		}
		r, err := h.tenancy.UpdateAutomation(ctx, user, req.Workspace, req.Project, req.Automation, tenancyMeta(ctx), req.Params.IfMatch, req.Body.Name, d, req.Body.RunAs)
		return api.UpdateAutomation200JSONResponse{Body: ruleValue(req.Workspace, r), Headers: api.UpdateAutomation200ResponseHeaders{ETag: versionTag(r.Version)}}, err
	}, func(c int, pb api.Problem) api.UpdateAutomationResponseObject {
		return api.UpdateAutomationdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) DeleteAutomation(ctx context.Context, req api.DeleteAutomationRequestObject) (api.DeleteAutomationResponseObject, error) {
	return automationCall(h, ctx, func(user uuid.UUID) (api.DeleteAutomationResponseObject, error) {
		return api.DeleteAutomation204Response{}, h.tenancy.DeleteAutomation(ctx, user, req.Workspace, req.Project, req.Automation, tenancyMeta(ctx), req.Params.IfMatch)
	}, func(c int, pb api.Problem) api.DeleteAutomationResponseObject {
		return api.DeleteAutomationdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) PublishAutomation(ctx context.Context, req api.PublishAutomationRequestObject) (api.PublishAutomationResponseObject, error) {
	return automationCall(h, ctx, func(user uuid.UUID) (api.PublishAutomationResponseObject, error) {
		r, err := h.tenancy.PublishAutomation(ctx, user, req.Workspace, req.Project, req.Automation, tenancyMeta(ctx), req.Params.IfMatch)
		return api.PublishAutomation200JSONResponse{Body: ruleValue(req.Workspace, r), Headers: api.PublishAutomation200ResponseHeaders{ETag: versionTag(r.Version)}}, err
	}, func(c int, pb api.Problem) api.PublishAutomationResponseObject {
		return api.PublishAutomationdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) SetAutomationState(ctx context.Context, req api.SetAutomationStateRequestObject) (api.SetAutomationStateResponseObject, error) {
	return automationCall(h, ctx, func(user uuid.UUID) (api.SetAutomationStateResponseObject, error) {
		r, err := h.tenancy.SetAutomationState(ctx, user, req.Workspace, req.Project, req.Automation, tenancyMeta(ctx), req.Params.IfMatch, req.Body.Enabled)
		return api.SetAutomationState200JSONResponse{Body: ruleValue(req.Workspace, r), Headers: api.SetAutomationState200ResponseHeaders{ETag: versionTag(r.Version)}}, err
	}, func(c int, pb api.Problem) api.SetAutomationStateResponseObject {
		return api.SetAutomationStatedefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) RotateAutomationSecret(ctx context.Context, req api.RotateAutomationSecretRequestObject) (api.RotateAutomationSecretResponseObject, error) {
	return automationCall(h, ctx, func(user uuid.UUID) (api.RotateAutomationSecretResponseObject, error) {
		secret, err := h.tenancy.RotateAutomationSecret(ctx, user, req.Workspace, req.Project, req.Automation, tenancyMeta(ctx))
		return api.RotateAutomationSecret200JSONResponse{Secret: secret}, err
	}, func(c int, pb api.Problem) api.RotateAutomationSecretResponseObject {
		return api.RotateAutomationSecretdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) ListAutomationVersions(ctx context.Context, req api.ListAutomationVersionsRequestObject) (api.ListAutomationVersionsResponseObject, error) {
	return automationCall(h, ctx, func(user uuid.UUID) (api.ListAutomationVersionsResponseObject, error) {
		rows, err := h.tenancy.ListAutomationVersions(ctx, user, req.Workspace, req.Project, req.Automation)
		items := make([]api.AutomationVersion, len(rows))
		for i, v := range rows {
			items[i] = api.AutomationVersion{Number: v.Number, Definition: apiDefinition(v.Definition), PublishedBy: v.PublishedBy, PublishedAt: v.PublishedAt}
		}
		return api.ListAutomationVersions200JSONResponse{Items: items}, err
	}, func(c int, pb api.Problem) api.ListAutomationVersionsResponseObject {
		return api.ListAutomationVersionsdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) DryRunAutomation(ctx context.Context, req api.DryRunAutomationRequestObject) (api.DryRunAutomationResponseObject, error) {
	return automationCall(h, ctx, func(user uuid.UUID) (api.DryRunAutomationResponseObject, error) {
		published := req.Body.Published != nil && *req.Body.Published
		problems, steps, err := h.tenancy.DryRunAutomation(ctx, user, req.Workspace, req.Project, req.Automation, req.Body.IssueId, published)
		out := api.AutomationDryRun{Problems: problemsValue(problems), Steps: make([]api.AutomationDryRunStep, len(steps))}
		for i, s := range steps {
			out.Steps[i] = api.AutomationDryRunStep{NodeId: s.NodeID, Type: api.AutomationDryRunStepType(s.Type),
				Outcome: api.AutomationDryRunStepOutcome(s.Outcome), Description: s.Description}
		}
		return api.DryRunAutomation200JSONResponse(out), err
	}, func(c int, pb api.Problem) api.DryRunAutomationResponseObject {
		return api.DryRunAutomationdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) ExportAutomation(ctx context.Context, req api.ExportAutomationRequestObject) (api.ExportAutomationResponseObject, error) {
	return automationCall(h, ctx, func(user uuid.UUID) (api.ExportAutomationResponseObject, error) {
		r, err := h.tenancy.GetAutomation(ctx, user, req.Workspace, req.Project, req.Automation)
		return api.ExportAutomation200JSONResponse{Format: api.SchotyAutomation1, Name: r.Name, Definition: apiDefinition(r.Draft)}, err
	}, func(c int, pb api.Problem) api.ExportAutomationResponseObject {
		return api.ExportAutomationdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) ImportAutomation(ctx context.Context, req api.ImportAutomationRequestObject) (api.ImportAutomationResponseObject, error) {
	return automationCall(h, ctx, func(user uuid.UUID) (api.ImportAutomationResponseObject, error) {
		d, err := definitionOf(req.Body.Definition)
		if err != nil {
			return nil, err
		}
		r, missing, err := h.tenancy.ImportAutomation(ctx, user, req.Workspace, req.Project, tenancyMeta(ctx), req.Body.Name, d)
		return api.ImportAutomation201JSONResponse{Rule: ruleValue(req.Workspace, r), Missing: missing}, err
	}, func(c int, pb api.Problem) api.ImportAutomationResponseObject {
		return api.ImportAutomationdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) ListAutomationRuns(ctx context.Context, req api.ListAutomationRunsRequestObject) (api.ListAutomationRunsResponseObject, error) {
	return automationCall(h, ctx, func(user uuid.UUID) (api.ListAutomationRunsResponseObject, error) {
		rows, next, err := h.tenancy.ListAutomationRuns(ctx, user, req.Workspace, req.Project, req.Automation, req.Params.Cursor, pageLimit(req.Params.Limit))
		items := make([]api.AutomationRun, len(rows))
		for i, r := range rows {
			items[i] = runValue(r)
		}
		return api.ListAutomationRuns200JSONResponse{Items: items, NextCursor: next}, err
	}, func(c int, pb api.Problem) api.ListAutomationRunsResponseObject {
		return api.ListAutomationRunsdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) GetAutomationRun(ctx context.Context, req api.GetAutomationRunRequestObject) (api.GetAutomationRunResponseObject, error) {
	return automationCall(h, ctx, func(user uuid.UUID) (api.GetAutomationRunResponseObject, error) {
		r, err := h.tenancy.GetAutomationRun(ctx, user, req.Workspace, req.Project, req.Automation, req.Run)
		return api.GetAutomationRun200JSONResponse(runValue(r)), err
	}, func(c int, pb api.Problem) api.GetAutomationRunResponseObject {
		return api.GetAutomationRundefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) RetryAutomationRun(ctx context.Context, req api.RetryAutomationRunRequestObject) (api.RetryAutomationRunResponseObject, error) {
	return automationCall(h, ctx, func(user uuid.UUID) (api.RetryAutomationRunResponseObject, error) {
		r, err := h.tenancy.RetryAutomationRun(ctx, user, req.Workspace, req.Project, req.Automation, req.Run, tenancyMeta(ctx))
		return api.RetryAutomationRun200JSONResponse(runValue(r)), err
	}, func(c int, pb api.Problem) api.RetryAutomationRunResponseObject {
		return api.RetryAutomationRundefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) CancelAutomationRun(ctx context.Context, req api.CancelAutomationRunRequestObject) (api.CancelAutomationRunResponseObject, error) {
	return automationCall(h, ctx, func(user uuid.UUID) (api.CancelAutomationRunResponseObject, error) {
		r, err := h.tenancy.CancelAutomationRun(ctx, user, req.Workspace, req.Project, req.Automation, req.Run, tenancyMeta(ctx))
		return api.CancelAutomationRun200JSONResponse(runValue(r)), err
	}, func(c int, pb api.Problem) api.CancelAutomationRunResponseObject {
		return api.CancelAutomationRundefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

// automationWebhook receives inbound webhook triggers. The HMAC signature with the rule's
// secret is the only authentication, so it is outside the generated client API.
func automationWebhook(service *tenancy.Service, limits webhookLimits) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ip := limitKey(metaFrom(r.Context()).IP)
		if limits.failures.Blocked(ip) {
			w.Header().Set("Retry-After", "60")
			problem(w, r, http.StatusTooManyRequests, "rate_limited", "Too many failed deliveries. Try again in a minute.")
			return
		}
		workspace, err1 := uuid.Parse(chi.URLParam(r, "workspace"))
		rule, err2 := uuid.Parse(chi.URLParam(r, "rule"))
		if err1 != nil || err2 != nil {
			limits.failures.Allow(ip)
			problem(w, r, 404, "not_found", "Not found.")
			return
		}
		if limits.accepted.Blocked("automation:" + rule.String()) {
			w.Header().Set("Retry-After", "60")
			problem(w, r, http.StatusTooManyRequests, "rate_limited", "Too many deliveries for this rule.")
			return
		}
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 64<<10))
		if err != nil {
			limits.failures.Allow(ip)
			problem(w, r, http.StatusRequestEntityTooLarge, "body_too_large", "The request body is too large.")
			return
		}
		switch err := service.HandleAutomationWebhook(r.Context(), workspace, rule, r.Header, body); {
		case err == nil:
			limits.accepted.Allow("automation:" + rule.String())
			w.WriteHeader(http.StatusAccepted)
		case errors.Is(err, tenancy.ErrNotFound), errors.Is(err, tenancy.ErrAutomationWebhookSignature):
			limits.failures.Allow(ip)
			problem(w, r, 401, "invalid_signature", "Signature verification failed.")
		case errors.Is(err, tenancy.ErrAutomationWebhookMalformed):
			limits.failures.Allow(ip)
			problem(w, r, 400, "bad_request", "Malformed delivery.")
		default:
			problem(w, r, 500, "internal", "Internal error.")
		}
	}
}

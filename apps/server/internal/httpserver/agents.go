package httpserver

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"schoty/internal/agentrun"
	"schoty/internal/api"
	"schoty/internal/tenancy"

	"github.com/google/uuid"
)

// Who may call an agent operation.
const (
	anyPrincipal = iota
	agentOnly    // the agent protocol: an API token (with the agent scope, by the token table)
)

// agentCall runs fn for the principal and maps agent profile, pipeline, run and approval
// errors (V4-3, ADR 0046). The agent protocol refuses browser and native sessions.
func agentCall[T any](h *handlers, ctx context.Context, who int, fn func(uuid.UUID) (T, error), fail func(int, api.Problem) T) (T, error) {
	p, pr, code := h.signedIn(ctx)
	if pr != nil {
		return fail(code, *pr), nil
	}
	if who == agentOnly && p.TokenID == uuid.Nil {
		return fail(403, h.prob(ctx, 403, "agent_token_required", "Use an agent-scoped API token of the agent's service identity.")), nil
	}
	out, err := fn(p.UserID)
	if err == nil {
		return out, nil
	}
	var exceeded tenancy.BudgetExceededError
	var currency tenancy.BudgetCurrencyError
	var gap tenancy.SeqGapError
	var problems agentrun.Problems
	conflict := func(code, title string) (T, error) { return fail(409, h.prob(ctx, 409, code, title)), nil }
	switch {
	case errors.As(err, &exceeded):
		pb := h.prob(ctx, 402, "budget_exceeded", budgetExceeded(exceeded, "run"))
		pb.BudgetId = &exceeded.BudgetID
		return fail(402, pb), nil
	case errors.As(err, &gap):
		pb := h.prob(ctx, 409, "event_sequence_gap", "Send the events in order without gaps.")
		pb.ExpectedSeq = &gap.Expected
		return fail(409, pb), nil
	case errors.As(err, &problems):
		fields := make([]api.FieldError, len(problems))
		for i, x := range problems {
			fields[i] = api.FieldError{Field: "draft." + x.StageID, Code: "invalid", Message: &x.Message}
		}
		return fail(422, h.prob(ctx, 422, "invalid_pipeline", "The pipeline has problems; fix them before publishing.", fields...)), nil
	case errors.As(err, &currency):
		return conflict("budget_currency_mismatch", "This run would be counted in "+currency.Wanted+", but "+budgetOwner[currency.Scope]+" budget is in "+currency.Currency+
			". A workspace admin can put both in one currency in Settings › Budgets.")
	case errors.Is(err, tenancy.ErrAgentProfileExists):
		return conflict("agent_profile_exists", "This service identity already has an agent profile.")
	case errors.Is(err, tenancy.ErrAgentProfileInUse):
		return conflict("agent_profile_in_use", "The profile has runs; disable it instead.")
	case errors.Is(err, tenancy.ErrAgentProfileDisabled):
		return conflict("agent_profile_disabled", "The agent profile is disabled.")
	case errors.Is(err, tenancy.ErrAgentRunActive):
		return conflict("run_active", "The issue already has an unfinished run of this pipeline by this agent.")
	case errors.Is(err, tenancy.ErrAgentRunState):
		return conflict("agent_run_state", "The run is not in a state that allows this.")
	case errors.Is(err, tenancy.ErrNoPullRequest):
		return conflict("no_pull_request", "This run opened no pull request to go on with.")
	case errors.Is(err, tenancy.ErrCIUnavailable):
		return conflict("ci_unavailable", "Schoty cannot read this pull request's checks: no working Git connection covers its repository in this project.")
	case errors.Is(err, tenancy.ErrGitRefreshBusy):
		return fail(429, h.prob(ctx, 429, "rate_limited", "Checks were read too often. Try again in a minute.")), nil
	case errors.Is(err, tenancy.ErrPullRequestClosed):
		return conflict("pull_request_closed", "The pull request is merged or closed. Start a new run instead.")
	case errors.Is(err, tenancy.ErrFollowUpActive):
		return conflict("run_active", "An agent already works on this pull request.")
	case errors.Is(err, tenancy.ErrApprovalDecided):
		return conflict("approval_decided", "This approval was already decided.")
	case errors.Is(err, tenancy.ErrApprovalExpired):
		return conflict("approval_expired", "This approval expired.")
	case errors.Is(err, tenancy.ErrApprovalPending):
		return conflict("approval_pending", "The run already waits for an approval.")
	case errors.Is(err, tenancy.ErrStaleLease):
		return conflict("stale_lease", "The lease is stale: a newer claim exists, the secret is wrong, or the lease expired.")
	case errors.Is(err, tenancy.ErrRunNotActive):
		return conflict("run_not_active", "The run is no longer held by an agent.")
	case errors.Is(err, tenancy.ErrNotReady):
		return conflict("not_ready", "The run is not ready to claim.")
	case errors.Is(err, tenancy.ErrConcurrencyLimit):
		return conflict("concurrency_limit", "The agent holds as many runs as its profile allows.")
	case errors.Is(err, tenancy.ErrEventConflict):
		return conflict("event_conflict", "Another event has this sequence number.")
	case errors.Is(err, tenancy.ErrUsageConflict):
		return conflict("usage_conflict", "Other usage has this usage id.")
	case errors.Is(err, tenancy.ErrStageTransition):
		return conflict("invalid_stage_transition", "The stage cannot move to that state now.")
	case errors.Is(err, tenancy.ErrStageApproval):
		return conflict("approval_required", "Request and obtain the stage's approval first.")
	case errors.Is(err, tenancy.ErrStageNotRunning):
		return conflict("stage_not_running", "A question needs its stage running under the current claim.")
	case errors.Is(err, tenancy.ErrPlanNotReady):
		return conflict("plan_not_ready", "The plan stage has not succeeded yet.")
	case errors.Is(err, tenancy.ErrPlanNotApproved):
		return conflict("plan_not_approved", "The run's plan is not approved.")
	case errors.Is(err, tenancy.ErrPlanNotRevisable):
		return conflict("plan_not_revisable", "This agent cannot change what it asked. Approve or reject it.")
	case errors.Is(err, tenancy.ErrAnswerRequired):
		return fail(422, h.prob(ctx, 422, "answer_required", "Approving a question needs an answer.")), nil
	case errors.Is(err, tenancy.ErrAnswerNotAllowed):
		return fail(422, h.prob(ctx, 422, "answer_not_allowed", "Only approving a question takes an answer.")), nil
	case errors.Is(err, tenancy.ErrStagesIncomplete):
		return conflict("stages_incomplete", "A run succeeds only when every stage succeeded.")
	case errors.Is(err, tenancy.ErrPushNotConfigured):
		return conflict("push_not_configured", "Push notifications are not configured on this server.")
	case errors.Is(err, tenancy.ErrPushTopic):
		return fail(422, h.prob(ctx, 422, "push_topic_not_allowed", "This app's bundle ID is not allowed on this server. The server operator can add it to SCHOTY_APNS_TOPICS.")), nil
	case errors.Is(err, tenancy.ErrPushSession):
		return fail(403, h.prob(ctx, 403, "session_required", "Register push tokens from a signed-in app or browser session.")), nil
	}
	if code, pb := h.fieldsProblem(ctx, err, "Check the fields of the agent request."); code != 0 {
		return fail(code, pb), nil
	}
	var zero T
	return zero, err
}

// budgetOwner is whose budget a scope's is, for the person who asked for the spend.
var budgetOwner = map[string]string{"workspace": "the workspace's", "project": "this project's", "user": "your", "agent": "this agent's"}

// budgetExceeded says which budget has no room and who can change it. It leaves out the amounts, which only admins may read.
func budgetExceeded(e tenancy.BudgetExceededError, what string) string {
	period, limit := "monthly", "cost"
	if e.Period == string(api.BudgetPeriodTotal) {
		period = "total"
	}
	if e.Tokens {
		limit = "token"
	}
	owner := budgetOwner[e.Scope]
	return strings.ToUpper(owner[:1]) + owner[1:] + " " + period + " " + limit + " budget has no room for this " + what + ". A workspace admin can raise it in Settings › Budgets."
}

// convert copies between the generated and the domain types through JSON, which both
// describe.
func convert[T any](in any) T {
	var out T
	raw, _ := json.Marshal(in)
	_ = json.Unmarshal(raw, &out)
	return out
}

func apiPipelineDefinition(d agentrun.Definition) api.PipelineDefinition {
	out := convert[api.PipelineDefinition](d)
	if out.Stages == nil {
		out.Stages = []api.PipelineStage{}
	}
	for i := range out.Stages {
		st := &out.Stages[i]
		if st.Needs == nil {
			st.Needs = []string{}
		}
		if st.Inputs == nil {
			st.Inputs = []api.PipelineStageInput{}
		}
		if st.Outputs == nil {
			st.Outputs = []api.PipelineStageOutput{}
		}
	}
	return out
}

func pipelineValue(p tenancy.Pipeline) api.Pipeline {
	v := api.Pipeline{Id: p.ID, ProjectId: p.ProjectID, Name: p.Name, Draft: apiPipelineDefinition(p.Draft), PublishedVersion: p.PublishedVersion,
		CreatedAt: p.CreatedAt, UpdatedAt: p.UpdatedAt, Version: p.Version, DraftProblems: make([]api.PipelineProblem, len(p.DraftProblems))}
	for i, x := range p.DraftProblems {
		v.DraftProblems[i] = api.PipelineProblem{Message: x.Message}
		if x.StageID != "" {
			id := x.StageID
			v.DraftProblems[i].StageId = &id
		}
	}
	if p.Published != nil {
		d := apiPipelineDefinition(*p.Published)
		v.Published = &d
	}
	return v
}

// --- profiles ---

func (h *handlers) ListAgentProfiles(ctx context.Context, req api.ListAgentProfilesRequestObject) (api.ListAgentProfilesResponseObject, error) {
	return agentCall(h, ctx, anyPrincipal, func(user uuid.UUID) (api.ListAgentProfilesResponseObject, error) {
		items, err := h.tenancy.ListAgentProfiles(ctx, user, req.Workspace)
		return api.ListAgentProfiles200JSONResponse{Items: items}, err
	}, func(c int, pb api.Problem) api.ListAgentProfilesResponseObject {
		return api.ListAgentProfilesdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) CreateAgentProfile(ctx context.Context, req api.CreateAgentProfileRequestObject) (api.CreateAgentProfileResponseObject, error) {
	return agentCall(h, ctx, anyPrincipal, func(user uuid.UUID) (api.CreateAgentProfileResponseObject, error) {
		v, err := h.tenancy.CreateAgentProfile(ctx, user, req.Workspace, tenancyMeta(ctx), *req.Body)
		return api.CreateAgentProfile201JSONResponse{Body: v, Headers: api.CreateAgentProfile201ResponseHeaders{ETag: versionTag(v.Version)}}, err
	}, func(c int, pb api.Problem) api.CreateAgentProfileResponseObject {
		return api.CreateAgentProfiledefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) UpdateAgentProfile(ctx context.Context, req api.UpdateAgentProfileRequestObject) (api.UpdateAgentProfileResponseObject, error) {
	return agentCall(h, ctx, anyPrincipal, func(user uuid.UUID) (api.UpdateAgentProfileResponseObject, error) {
		v, err := h.tenancy.UpdateAgentProfile(ctx, user, req.Workspace, req.AgentProfile, tenancyMeta(ctx), req.Params.IfMatch, *req.Body)
		return api.UpdateAgentProfile200JSONResponse{Body: v, Headers: api.UpdateAgentProfile200ResponseHeaders{ETag: versionTag(v.Version)}}, err
	}, func(c int, pb api.Problem) api.UpdateAgentProfileResponseObject {
		return api.UpdateAgentProfiledefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) DeleteAgentProfile(ctx context.Context, req api.DeleteAgentProfileRequestObject) (api.DeleteAgentProfileResponseObject, error) {
	return agentCall(h, ctx, anyPrincipal, func(user uuid.UUID) (api.DeleteAgentProfileResponseObject, error) {
		return api.DeleteAgentProfile204Response{}, h.tenancy.DeleteAgentProfile(ctx, user, req.Workspace, req.AgentProfile, tenancyMeta(ctx), req.Params.IfMatch)
	}, func(c int, pb api.Problem) api.DeleteAgentProfileResponseObject {
		return api.DeleteAgentProfiledefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

// --- pipelines ---

func (h *handlers) ListPipelines(ctx context.Context, req api.ListPipelinesRequestObject) (api.ListPipelinesResponseObject, error) {
	return agentCall(h, ctx, anyPrincipal, func(user uuid.UUID) (api.ListPipelinesResponseObject, error) {
		rows, err := h.tenancy.ListPipelines(ctx, user, req.Workspace, req.Project)
		items := make([]api.Pipeline, len(rows))
		for i, p := range rows {
			items[i] = pipelineValue(p)
		}
		return api.ListPipelines200JSONResponse{Items: items}, err
	}, func(c int, pb api.Problem) api.ListPipelinesResponseObject {
		return api.ListPipelinesdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) CreatePipeline(ctx context.Context, req api.CreatePipelineRequestObject) (api.CreatePipelineResponseObject, error) {
	return agentCall(h, ctx, anyPrincipal, func(user uuid.UUID) (api.CreatePipelineResponseObject, error) {
		p, err := h.tenancy.CreatePipeline(ctx, user, req.Workspace, req.Project, tenancyMeta(ctx), req.Body.Name, convert[agentrun.Definition](req.Body.Draft))
		return api.CreatePipeline201JSONResponse{Body: pipelineValue(p), Headers: api.CreatePipeline201ResponseHeaders{ETag: versionTag(p.Version)}}, err
	}, func(c int, pb api.Problem) api.CreatePipelineResponseObject {
		return api.CreatePipelinedefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) GetPipeline(ctx context.Context, req api.GetPipelineRequestObject) (api.GetPipelineResponseObject, error) {
	return agentCall(h, ctx, anyPrincipal, func(user uuid.UUID) (api.GetPipelineResponseObject, error) {
		p, err := h.tenancy.GetPipeline(ctx, user, req.Workspace, req.Project, req.Pipeline)
		return api.GetPipeline200JSONResponse{Body: pipelineValue(p), Headers: api.GetPipeline200ResponseHeaders{ETag: versionTag(p.Version)}}, err
	}, func(c int, pb api.Problem) api.GetPipelineResponseObject {
		return api.GetPipelinedefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) UpdatePipeline(ctx context.Context, req api.UpdatePipelineRequestObject) (api.UpdatePipelineResponseObject, error) {
	return agentCall(h, ctx, anyPrincipal, func(user uuid.UUID) (api.UpdatePipelineResponseObject, error) {
		p, err := h.tenancy.UpdatePipeline(ctx, user, req.Workspace, req.Project, req.Pipeline, tenancyMeta(ctx), req.Params.IfMatch, req.Body.Name,
			convert[agentrun.Definition](req.Body.Draft))
		return api.UpdatePipeline200JSONResponse{Body: pipelineValue(p), Headers: api.UpdatePipeline200ResponseHeaders{ETag: versionTag(p.Version)}}, err
	}, func(c int, pb api.Problem) api.UpdatePipelineResponseObject {
		return api.UpdatePipelinedefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) PublishPipeline(ctx context.Context, req api.PublishPipelineRequestObject) (api.PublishPipelineResponseObject, error) {
	return agentCall(h, ctx, anyPrincipal, func(user uuid.UUID) (api.PublishPipelineResponseObject, error) {
		p, err := h.tenancy.PublishPipeline(ctx, user, req.Workspace, req.Project, req.Pipeline, tenancyMeta(ctx), req.Params.IfMatch)
		return api.PublishPipeline200JSONResponse{Body: pipelineValue(p), Headers: api.PublishPipeline200ResponseHeaders{ETag: versionTag(p.Version)}}, err
	}, func(c int, pb api.Problem) api.PublishPipelineResponseObject {
		return api.PublishPipelinedefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) ListPipelineVersions(ctx context.Context, req api.ListPipelineVersionsRequestObject) (api.ListPipelineVersionsResponseObject, error) {
	return agentCall(h, ctx, anyPrincipal, func(user uuid.UUID) (api.ListPipelineVersionsResponseObject, error) {
		items, err := h.tenancy.ListPipelineVersions(ctx, user, req.Workspace, req.Project, req.Pipeline)
		for i := range items {
			items[i].Definition = apiPipelineDefinition(convert[agentrun.Definition](items[i].Definition))
		}
		return api.ListPipelineVersions200JSONResponse{Items: items}, err
	}, func(c int, pb api.Problem) api.ListPipelineVersionsResponseObject {
		return api.ListPipelineVersionsdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

// --- runs (people) ---

func (h *handlers) QueueAgentRun(ctx context.Context, req api.QueueAgentRunRequestObject) (api.QueueAgentRunResponseObject, error) {
	return agentCall(h, ctx, anyPrincipal, func(user uuid.UUID) (api.QueueAgentRunResponseObject, error) {
		v, err := h.tenancy.QueueAgentRun(ctx, user, req.Workspace, req.Issue, tenancyMeta(ctx), *req.Body)
		return api.QueueAgentRun201JSONResponse(v), err
	}, func(c int, pb api.Problem) api.QueueAgentRunResponseObject {
		return api.QueueAgentRundefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) ListIssueAgentRuns(ctx context.Context, req api.ListIssueAgentRunsRequestObject) (api.ListIssueAgentRunsResponseObject, error) {
	return agentCall(h, ctx, anyPrincipal, func(user uuid.UUID) (api.ListIssueAgentRunsResponseObject, error) {
		items, err := h.tenancy.ListIssueAgentRuns(ctx, user, req.Workspace, req.Issue)
		return api.ListIssueAgentRuns200JSONResponse{Items: items}, err
	}, func(c int, pb api.Problem) api.ListIssueAgentRunsResponseObject {
		return api.ListIssueAgentRunsdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

// ListAgentRuns serves people (runs in readable projects) and agents (an API token sees
// only its own profile's runs).
func (h *handlers) ListAgentRuns(ctx context.Context, req api.ListAgentRunsRequestObject) (api.ListAgentRunsResponseObject, error) {
	return agentCall(h, ctx, anyPrincipal, func(user uuid.UUID) (api.ListAgentRunsResponseObject, error) {
		p, _ := principalFrom(ctx)
		f := tenancy.AgentRunFilter{State: (*string)(req.Params.State), Group: (*string)(req.Params.Group), Project: req.Params.ProjectId, Issue: req.Params.IssueId,
			Profile: req.Params.AgentProfileId, Cursor: req.Params.Cursor, Limit: 50, OwnProfile: p.TokenID != uuid.Nil}
		if req.Params.Limit != nil {
			f.Limit = *req.Params.Limit
		}
		list, err := h.tenancy.ListAgentRuns(ctx, user, req.Workspace, f)
		return api.ListAgentRuns200JSONResponse(list), err
	}, func(c int, pb api.Problem) api.ListAgentRunsResponseObject {
		return api.ListAgentRunsdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) GetAgentRun(ctx context.Context, req api.GetAgentRunRequestObject) (api.GetAgentRunResponseObject, error) {
	return agentCall(h, ctx, anyPrincipal, func(user uuid.UUID) (api.GetAgentRunResponseObject, error) {
		v, err := h.tenancy.GetAgentRun(ctx, user, req.Workspace, req.AgentRun)
		return api.GetAgentRun200JSONResponse(v), err
	}, func(c int, pb api.Problem) api.GetAgentRunResponseObject {
		return api.GetAgentRundefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) ListAgentRunEvents(ctx context.Context, req api.ListAgentRunEventsRequestObject) (api.ListAgentRunEventsResponseObject, error) {
	return agentCall(h, ctx, anyPrincipal, func(user uuid.UUID) (api.ListAgentRunEventsResponseObject, error) {
		limit := int32(50)
		if req.Params.Limit != nil {
			limit = *req.Params.Limit
		}
		v, err := h.tenancy.ListAgentRunEvents(ctx, user, req.Workspace, req.AgentRun, deref(req.Params.After), limit)
		return api.ListAgentRunEvents200JSONResponse(v), err
	}, func(c int, pb api.Problem) api.ListAgentRunEventsResponseObject {
		return api.ListAgentRunEventsdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) DeleteAgentRun(ctx context.Context, req api.DeleteAgentRunRequestObject) (api.DeleteAgentRunResponseObject, error) {
	return agentCall(h, ctx, anyPrincipal, func(user uuid.UUID) (api.DeleteAgentRunResponseObject, error) {
		return api.DeleteAgentRun204Response{}, h.tenancy.DeleteAgentRun(ctx, user, req.Workspace, req.AgentRun, tenancyMeta(ctx))
	}, func(c int, pb api.Problem) api.DeleteAgentRunResponseObject {
		return api.DeleteAgentRundefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) CancelAgentRun(ctx context.Context, req api.CancelAgentRunRequestObject) (api.CancelAgentRunResponseObject, error) {
	return agentCall(h, ctx, anyPrincipal, func(user uuid.UUID) (api.CancelAgentRunResponseObject, error) {
		v, err := h.tenancy.CancelAgentRun(ctx, user, req.Workspace, req.AgentRun, tenancyMeta(ctx))
		return api.CancelAgentRun200JSONResponse(v), err
	}, func(c int, pb api.Problem) api.CancelAgentRunResponseObject {
		return api.CancelAgentRundefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) RequeueAgentRun(ctx context.Context, req api.RequeueAgentRunRequestObject) (api.RequeueAgentRunResponseObject, error) {
	return agentCall(h, ctx, anyPrincipal, func(user uuid.UUID) (api.RequeueAgentRunResponseObject, error) {
		v, err := h.tenancy.RequeueAgentRun(ctx, user, req.Workspace, req.AgentRun, tenancyMeta(ctx))
		return api.RequeueAgentRun200JSONResponse(v), err
	}, func(c int, pb api.Problem) api.RequeueAgentRunResponseObject {
		return api.RequeueAgentRundefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) FollowUpAgentRun(ctx context.Context, req api.FollowUpAgentRunRequestObject) (api.FollowUpAgentRunResponseObject, error) {
	return agentCall(h, ctx, anyPrincipal, func(user uuid.UUID) (api.FollowUpAgentRunResponseObject, error) {
		v, err := h.tenancy.FollowUpAgentRun(ctx, user, req.Workspace, req.AgentRun, tenancyMeta(ctx), *req.Body)
		return api.FollowUpAgentRun201JSONResponse(v), err
	}, func(c int, pb api.Problem) api.FollowUpAgentRunResponseObject {
		return api.FollowUpAgentRundefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

// --- the agent protocol ---

func (h *handlers) GetAgentRunPipeline(ctx context.Context, req api.GetAgentRunPipelineRequestObject) (api.GetAgentRunPipelineResponseObject, error) {
	return agentCall(h, ctx, agentOnly, func(user uuid.UUID) (api.GetAgentRunPipelineResponseObject, error) {
		v, err := h.tenancy.AgentRunPipeline(ctx, user, req.Workspace, req.AgentRun)
		v.Definition = apiPipelineDefinition(convert[agentrun.Definition](v.Definition))
		return api.GetAgentRunPipeline200JSONResponse(v), err
	}, func(c int, pb api.Problem) api.GetAgentRunPipelineResponseObject {
		return api.GetAgentRunPipelinedefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) ClaimAgentRun(ctx context.Context, req api.ClaimAgentRunRequestObject) (api.ClaimAgentRunResponseObject, error) {
	return agentCall(h, ctx, agentOnly, func(user uuid.UUID) (api.ClaimAgentRunResponseObject, error) {
		v, err := h.tenancy.ClaimAgentRun(ctx, user, req.Workspace, req.AgentRun, tenancyMeta(ctx))
		return api.ClaimAgentRun200JSONResponse(v), err
	}, func(c int, pb api.Problem) api.ClaimAgentRunResponseObject {
		return api.ClaimAgentRundefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) HeartbeatAgentRun(ctx context.Context, req api.HeartbeatAgentRunRequestObject) (api.HeartbeatAgentRunResponseObject, error) {
	return agentCall(h, ctx, agentOnly, func(user uuid.UUID) (api.HeartbeatAgentRunResponseObject, error) {
		v, err := h.tenancy.HeartbeatAgentRun(ctx, user, req.Workspace, req.AgentRun, tenancyMeta(ctx), tenancy.LeaseProof{Fence: req.Body.Fence, Secret: req.Body.LeaseSecret})
		return api.HeartbeatAgentRun200JSONResponse(v), err
	}, func(c int, pb api.Problem) api.HeartbeatAgentRunResponseObject {
		return api.HeartbeatAgentRundefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) CheckAgentRunCI(ctx context.Context, req api.CheckAgentRunCIRequestObject) (api.CheckAgentRunCIResponseObject, error) {
	return agentCall(h, ctx, agentOnly, func(user uuid.UUID) (api.CheckAgentRunCIResponseObject, error) {
		v, err := h.tenancy.CheckAgentRunCI(ctx, user, req.Workspace, req.AgentRun, tenancy.LeaseProof{Fence: req.Body.Fence, Secret: req.Body.LeaseSecret})
		return api.CheckAgentRunCI200JSONResponse(v), err
	}, func(c int, pb api.Problem) api.CheckAgentRunCIResponseObject {
		return api.CheckAgentRunCIdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) IssueAgentRunToken(ctx context.Context, req api.IssueAgentRunTokenRequestObject) (api.IssueAgentRunTokenResponseObject, error) {
	return agentCall(h, ctx, agentOnly, func(user uuid.UUID) (api.IssueAgentRunTokenResponseObject, error) {
		v, err := h.tenancy.IssueRunToken(ctx, user, req.Workspace, req.AgentRun, tenancyMeta(ctx), tenancy.LeaseProof{Fence: req.Body.Fence, Secret: req.Body.LeaseSecret})
		return api.IssueAgentRunToken201JSONResponse(v), err
	}, func(c int, pb api.Problem) api.IssueAgentRunTokenResponseObject {
		return api.IssueAgentRunTokendefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) ReportAgentRunEvent(ctx context.Context, req api.ReportAgentRunEventRequestObject) (api.ReportAgentRunEventResponseObject, error) {
	return agentCall(h, ctx, agentOnly, func(user uuid.UUID) (api.ReportAgentRunEventResponseObject, error) {
		v, err := h.tenancy.ReportAgentRunEvent(ctx, user, req.Workspace, req.AgentRun, tenancyMeta(ctx), *req.Body)
		return api.ReportAgentRunEvent200JSONResponse(v), err
	}, func(c int, pb api.Problem) api.ReportAgentRunEventResponseObject {
		return api.ReportAgentRunEventdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) ReportAgentRunUsage(ctx context.Context, req api.ReportAgentRunUsageRequestObject) (api.ReportAgentRunUsageResponseObject, error) {
	return agentCall(h, ctx, agentOnly, func(user uuid.UUID) (api.ReportAgentRunUsageResponseObject, error) {
		v, err := h.tenancy.ReportAgentRunUsage(ctx, user, req.Workspace, req.AgentRun, tenancyMeta(ctx), *req.Body)
		return api.ReportAgentRunUsage200JSONResponse(v), err
	}, func(c int, pb api.Problem) api.ReportAgentRunUsageResponseObject {
		return api.ReportAgentRunUsagedefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) RequestAgentApproval(ctx context.Context, req api.RequestAgentApprovalRequestObject) (api.RequestAgentApprovalResponseObject, error) {
	return agentCall(h, ctx, agentOnly, func(user uuid.UUID) (api.RequestAgentApprovalResponseObject, error) {
		v, err := h.tenancy.RequestAgentApproval(ctx, user, req.Workspace, req.AgentRun, tenancyMeta(ctx), *req.Body)
		return api.RequestAgentApproval201JSONResponse(v), err
	}, func(c int, pb api.Problem) api.RequestAgentApprovalResponseObject {
		return api.RequestAgentApprovaldefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) CompleteAgentRun(ctx context.Context, req api.CompleteAgentRunRequestObject) (api.CompleteAgentRunResponseObject, error) {
	return agentCall(h, ctx, agentOnly, func(user uuid.UUID) (api.CompleteAgentRunResponseObject, error) {
		v, err := h.tenancy.CompleteAgentRun(ctx, user, req.Workspace, req.AgentRun, tenancyMeta(ctx), *req.Body)
		return api.CompleteAgentRun200JSONResponse(v), err
	}, func(c int, pb api.Problem) api.CompleteAgentRunResponseObject {
		return api.CompleteAgentRundefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

// --- approvals (people) ---

func (h *handlers) ListApprovals(ctx context.Context, req api.ListApprovalsRequestObject) (api.ListApprovalsResponseObject, error) {
	return agentCall(h, ctx, anyPrincipal, func(user uuid.UUID) (api.ListApprovalsResponseObject, error) {
		items, err := h.tenancy.ListApprovals(ctx, user, req.Workspace, (*string)(req.Params.State), req.Params.RunId)
		return api.ListApprovals200JSONResponse{Items: items}, err
	}, func(c int, pb api.Problem) api.ListApprovalsResponseObject {
		return api.ListApprovalsdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) ApproveApproval(ctx context.Context, req api.ApproveApprovalRequestObject) (api.ApproveApprovalResponseObject, error) {
	return agentCall(h, ctx, anyPrincipal, func(user uuid.UUID) (api.ApproveApprovalResponseObject, error) {
		v, err := h.tenancy.DecideApproval(ctx, user, req.Workspace, req.Approval, tenancyMeta(ctx), true, req.Body.Comment, req.Body.Answer)
		return api.ApproveApproval200JSONResponse(v), err
	}, func(c int, pb api.Problem) api.ApproveApprovalResponseObject {
		return api.ApproveApprovaldefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) RejectApproval(ctx context.Context, req api.RejectApprovalRequestObject) (api.RejectApprovalResponseObject, error) {
	return agentCall(h, ctx, anyPrincipal, func(user uuid.UUID) (api.RejectApprovalResponseObject, error) {
		v, err := h.tenancy.DecideApproval(ctx, user, req.Workspace, req.Approval, tenancyMeta(ctx), false, req.Body.Comment, req.Body.Answer)
		return api.RejectApproval200JSONResponse(v), err
	}, func(c int, pb api.Problem) api.RejectApprovalResponseObject {
		return api.RejectApprovaldefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) RequestApprovalChanges(ctx context.Context, req api.RequestApprovalChangesRequestObject) (api.RequestApprovalChangesResponseObject, error) {
	return agentCall(h, ctx, anyPrincipal, func(user uuid.UUID) (api.RequestApprovalChangesResponseObject, error) {
		v, err := h.tenancy.RequestPlanChanges(ctx, user, req.Workspace, req.Approval, tenancyMeta(ctx), req.Body.Changes)
		return api.RequestApprovalChanges200JSONResponse(v), err
	}, func(c int, pb api.Problem) api.RequestApprovalChangesResponseObject {
		return api.RequestApprovalChangesdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func deref[T any](p *T) T {
	var zero T
	if p == nil {
		return zero
	}
	return *p
}

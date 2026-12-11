package httpserver

import (
	"context"

	"schoty/internal/api"
	"schoty/internal/tenancy"

	"github.com/google/uuid"
)

// Push device and Live Activity tokens (V5-3, ADR 0051). API tokens cannot reach these
// operations (not in the token table); tokens bind to the caller's session.

func sessionOf(ctx context.Context) uuid.UUID {
	p, _ := principalFrom(ctx)
	return p.SessionID
}

func pushTarget(in api.PushTokenInput) tenancy.PushTarget {
	return tenancy.PushTarget{Token: in.Token, Environment: string(in.Environment), Topic: in.Topic}
}

func (h *handlers) RegisterPushDevice(ctx context.Context, req api.RegisterPushDeviceRequestObject) (api.RegisterPushDeviceResponseObject, error) {
	return agentCall(h, ctx, anyPrincipal, func(user uuid.UUID) (api.RegisterPushDeviceResponseObject, error) {
		return api.RegisterPushDevice204Response{}, h.tenancy.RegisterPushDevice(ctx, user, sessionOf(ctx), req.Workspace, tenancyMeta(ctx), pushTarget(*req.Body))
	}, func(c int, pb api.Problem) api.RegisterPushDeviceResponseObject {
		return api.RegisterPushDevicedefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) RemovePushDevice(ctx context.Context, req api.RemovePushDeviceRequestObject) (api.RemovePushDeviceResponseObject, error) {
	return agentCall(h, ctx, anyPrincipal, func(user uuid.UUID) (api.RemovePushDeviceResponseObject, error) {
		return api.RemovePushDevice204Response{}, h.tenancy.RemovePushDevice(ctx, user, req.Workspace, tenancyMeta(ctx), req.Body.Token)
	}, func(c int, pb api.Problem) api.RemovePushDeviceResponseObject {
		return api.RemovePushDevicedefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) RegisterLiveActivity(ctx context.Context, req api.RegisterLiveActivityRequestObject) (api.RegisterLiveActivityResponseObject, error) {
	return agentCall(h, ctx, anyPrincipal, func(user uuid.UUID) (api.RegisterLiveActivityResponseObject, error) {
		return api.RegisterLiveActivity204Response{}, h.tenancy.RegisterLiveActivity(ctx, user, sessionOf(ctx), req.Workspace, req.AgentRun, pushTarget(*req.Body))
	}, func(c int, pb api.Problem) api.RegisterLiveActivityResponseObject {
		return api.RegisterLiveActivitydefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) RemoveLiveActivity(ctx context.Context, req api.RemoveLiveActivityRequestObject) (api.RemoveLiveActivityResponseObject, error) {
	return agentCall(h, ctx, anyPrincipal, func(user uuid.UUID) (api.RemoveLiveActivityResponseObject, error) {
		return api.RemoveLiveActivity204Response{}, h.tenancy.RemoveLiveActivity(ctx, user, req.Workspace, req.AgentRun)
	}, func(c int, pb api.Problem) api.RemoveLiveActivityResponseObject {
		return api.RemoveLiveActivitydefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

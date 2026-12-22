package httpserver

import (
	"context"
	"errors"

	"schoty/internal/api"
	"schoty/internal/tenancy"

	"github.com/google/uuid"
	openapi "github.com/oapi-codegen/runtime/types"
)

func milestoneUpdate(update *api.NullableMilestoneUpdate) *tenancy.MilestoneChange {
	if update == nil {
		return nil
	}
	change := &tenancy.MilestoneChange{}
	if id, err := update.Value.Get(); err == nil {
		change.ID = &id
	}
	return change
}

func milestoneValue(m tenancy.Milestone) api.Milestone {
	v := api.Milestone{Id: m.ID, ProjectId: m.ProjectID, Name: m.Name, Description: m.Description, State: api.MilestoneState(m.State),
		ReleasedAt: m.ReleasedAt, ReleaseName: m.ReleaseName, ReleaseNotes: &m.ReleaseNotes, CreatedAt: m.CreatedAt, UpdatedAt: m.UpdatedAt, Version: m.Version,
		Progress: api.MilestoneProgress{Total: m.Total, Done: m.Done, Canceled: m.Canceled}}
	if m.StartDate.Valid {
		v.StartDate = &openapi.Date{Time: m.StartDate.Time}
	}
	if m.TargetDate.Valid {
		v.TargetDate = &openapi.Date{Time: m.TargetDate.Time}
	}
	return v
}

// milestoneCall runs fn for a signed-in principal and maps errors.
func milestoneCall[T any](h *handlers, ctx context.Context, fn func(userID uuid.UUID) (T, error), fail func(int, api.Problem) T) (T, error) {
	p, pr, code := h.signedIn(ctx)
	if pr != nil {
		return fail(code, *pr), nil
	}
	out, err := fn(p.UserID)
	if errors.Is(err, tenancy.ErrMilestoneName) {
		return fail(409, h.prob(ctx, 409, "milestone_name_taken", "This project already has a milestone with that name.")), nil
	}
	if errors.Is(err, tenancy.ErrMilestoneReleased) {
		return fail(409, h.prob(ctx, 409, "milestone_released", "This milestone is already released. Reopen it first to release it again.")), nil
	}
	if errors.Is(err, tenancy.ErrMilestoneClosed) {
		return fail(409, h.prob(ctx, 409, "milestone_closed", "This milestone is closed. Reopen it first to release it.")), nil
	}
	if code, pb := h.fieldsProblem(ctx, err, "Check the milestone fields."); code != 0 {
		return fail(code, pb), nil
	} else if err != nil {
		var zero T
		return zero, err
	}
	return out, nil
}

func (h *handlers) ListMilestones(ctx context.Context, req api.ListMilestonesRequestObject) (api.ListMilestonesResponseObject, error) {
	return milestoneCall(h, ctx, func(user uuid.UUID) (api.ListMilestonesResponseObject, error) {
		rows, err := h.tenancy.ListMilestones(ctx, user, req.Workspace, req.Project)
		items := make([]api.Milestone, len(rows))
		for i, m := range rows {
			items[i] = milestoneValue(m)
		}
		return api.ListMilestones200JSONResponse{Items: items}, err
	}, func(c int, pb api.Problem) api.ListMilestonesResponseObject {
		return api.ListMilestonesdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) GetMilestone(ctx context.Context, req api.GetMilestoneRequestObject) (api.GetMilestoneResponseObject, error) {
	return milestoneCall(h, ctx, func(user uuid.UUID) (api.GetMilestoneResponseObject, error) {
		m, err := h.tenancy.GetMilestone(ctx, user, req.Workspace, req.Project, req.Milestone)
		return api.GetMilestone200JSONResponse{Body: milestoneValue(m), Headers: api.GetMilestone200ResponseHeaders{ETag: versionTag(m.Version)}}, err
	}, func(c int, pb api.Problem) api.GetMilestoneResponseObject {
		return api.GetMilestonedefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) CreateMilestone(ctx context.Context, req api.CreateMilestoneRequestObject) (api.CreateMilestoneResponseObject, error) {
	return milestoneCall(h, ctx, func(user uuid.UUID) (api.CreateMilestoneResponseObject, error) {
		m, err := h.tenancy.CreateMilestone(ctx, user, req.Workspace, req.Project, tenancyMeta(ctx), *req.Body)
		return api.CreateMilestone201JSONResponse{Body: milestoneValue(m), Headers: api.CreateMilestone201ResponseHeaders{ETag: versionTag(m.Version)}}, err
	}, func(c int, pb api.Problem) api.CreateMilestoneResponseObject {
		return api.CreateMilestonedefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) UpdateMilestone(ctx context.Context, req api.UpdateMilestoneRequestObject) (api.UpdateMilestoneResponseObject, error) {
	return milestoneCall(h, ctx, func(user uuid.UUID) (api.UpdateMilestoneResponseObject, error) {
		m, err := h.tenancy.UpdateMilestone(ctx, user, req.Workspace, req.Project, req.Milestone, tenancyMeta(ctx), req.Params.IfMatch, *req.Body)
		return api.UpdateMilestone200JSONResponse{Body: milestoneValue(m), Headers: api.UpdateMilestone200ResponseHeaders{ETag: versionTag(m.Version)}}, err
	}, func(c int, pb api.Problem) api.UpdateMilestoneResponseObject {
		return api.UpdateMilestonedefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) DeleteMilestone(ctx context.Context, req api.DeleteMilestoneRequestObject) (api.DeleteMilestoneResponseObject, error) {
	return milestoneCall(h, ctx, func(user uuid.UUID) (api.DeleteMilestoneResponseObject, error) {
		return api.DeleteMilestone204Response{}, h.tenancy.DeleteMilestone(ctx, user, req.Workspace, req.Project, req.Milestone, tenancyMeta(ctx), req.Params.IfMatch)
	}, func(c int, pb api.Problem) api.DeleteMilestoneResponseObject {
		return api.DeleteMilestonedefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) ReleaseMilestone(ctx context.Context, req api.ReleaseMilestoneRequestObject) (api.ReleaseMilestoneResponseObject, error) {
	return milestoneCall(h, ctx, func(user uuid.UUID) (api.ReleaseMilestoneResponseObject, error) {
		m, err := h.tenancy.ReleaseMilestone(ctx, user, req.Workspace, req.Project, req.Milestone, tenancyMeta(ctx), req.Params.IfMatch, req.Body.ReleaseName, req.Body.ReleaseNotes)
		return api.ReleaseMilestone200JSONResponse{Body: milestoneValue(m), Headers: api.ReleaseMilestone200ResponseHeaders{ETag: versionTag(m.Version)}}, err
	}, func(c int, pb api.Problem) api.ReleaseMilestoneResponseObject {
		return api.ReleaseMilestonedefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

func (h *handlers) GetMilestoneReleaseNotes(ctx context.Context, req api.GetMilestoneReleaseNotesRequestObject) (api.GetMilestoneReleaseNotesResponseObject, error) {
	return milestoneCall(h, ctx, func(user uuid.UUID) (api.GetMilestoneReleaseNotesResponseObject, error) {
		zone := ""
		if req.Params.TimeZone != nil {
			zone = *req.Params.TimeZone
		}
		md, err := h.tenancy.ReleaseNotes(ctx, user, req.Workspace, req.Project, req.Milestone, zone)
		return api.GetMilestoneReleaseNotes200JSONResponse{Markdown: md}, err
	}, func(c int, pb api.Problem) api.GetMilestoneReleaseNotesResponseObject {
		return api.GetMilestoneReleaseNotesdefaultApplicationProblemPlusJSONResponse{StatusCode: c, Body: pb}
	})
}

package httpserver

import (
	"context"
	"errors"

	"schoty/internal/api"
	"schoty/internal/backup"
	"schoty/internal/identity"
)

// backupAdmin authorizes an instance administrator; recent additionally requires a fresh sign-in.
func (h *handlers) backupAdmin(ctx context.Context, recent bool) (identity.Principal, *api.Problem, int) {
	p, pr, code := h.signedIn(ctx)
	if pr != nil {
		return p, pr, code
	}
	err := h.Identity.RequireInstanceAdmin(ctx, p)
	if err == nil && recent {
		err = h.Identity.RequireRecentAuth(p)
	}
	switch {
	case err == nil && h.Backups == nil:
		pb := h.prob(ctx, 404, "not_found", "Not found.")
		return p, &pb, 404
	case errors.Is(err, identity.ErrRecentAuthRequired):
		pb := h.prob(ctx, 403, "recent_auth_required", "Confirm your password again to continue.")
		return p, &pb, 403
	case err != nil:
		if code, pb := h.identityProblem(ctx, err); code != 0 {
			return p, &pb, code
		}
		pb := h.prob(ctx, 500, "internal", "Internal error.")
		return p, &pb, 500
	}
	return p, nil, 0
}

func (h *handlers) GetBackupStatus(ctx context.Context, _ api.GetBackupStatusRequestObject) (api.GetBackupStatusResponseObject, error) {
	if _, pr, code := h.backupAdmin(ctx, false); pr != nil {
		return api.GetBackupStatusdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: *pr}, nil
	}
	st, err := h.Backups.Status(ctx)
	if err != nil {
		return nil, err
	}
	return api.GetBackupStatus200JSONResponse(backupStatusValue(st)), nil
}

func (h *handlers) UpdateBackupSettings(ctx context.Context, req api.UpdateBackupSettingsRequestObject) (api.UpdateBackupSettingsResponseObject, error) {
	p, pr, code := h.backupAdmin(ctx, true)
	if pr != nil {
		return api.UpdateBackupSettingsdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: *pr}, nil
	}
	b := req.Body
	err := h.Backups.SetSettings(ctx, p.UserID, RequestID(ctx), backup.Settings{Enabled: b.Enabled, Time: b.Time,
		KeepDaily: int(b.KeepDaily), KeepWeekly: int(b.KeepWeekly)})
	if code, pb := h.backupProblem(ctx, err); code != 0 {
		return api.UpdateBackupSettingsdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: pb}, nil
	} else if err != nil {
		return nil, err
	}
	st, err := h.Backups.Status(ctx)
	if err != nil {
		return nil, err
	}
	return api.UpdateBackupSettings200JSONResponse(backupStatusValue(st)), nil
}

func (h *handlers) StartBackup(ctx context.Context, _ api.StartBackupRequestObject) (api.StartBackupResponseObject, error) {
	p, pr, code := h.backupAdmin(ctx, false)
	if pr != nil {
		return api.StartBackupdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: *pr}, nil
	}
	run, err := h.Backups.RequestRun(ctx, p.UserID, RequestID(ctx))
	if code, pb := h.backupProblem(ctx, err); code != 0 {
		return api.StartBackupdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: pb}, nil
	} else if err != nil {
		return nil, err
	}
	return api.StartBackup202JSONResponse(backupRunValue(run)), nil
}

func (h *handlers) backupProblem(ctx context.Context, err error) (int, api.Problem) {
	switch {
	case errors.Is(err, backup.ErrInvalidSettings):
		msg := "Use a time HH:MM and keep 1 to 1000 backups."
		return 422, h.prob(ctx, 422, "validation_failed", "Invalid input.", api.FieldError{Field: "settings", Code: "invalid", Message: &msg})
	case errors.Is(err, backup.ErrUnavailable):
		return 409, h.prob(ctx, 409, "backups_unavailable", "Backups are not configured on this server.")
	case errors.Is(err, backup.ErrWorkerDown):
		return 409, h.prob(ctx, 409, "backups_unavailable", "The backup worker is not running. Start it (the Compose backup service) and try again.")
	case errors.Is(err, backup.ErrActive):
		return 409, h.prob(ctx, 409, "backup_active", "A backup is already queued or running.")
	}
	return 0, api.Problem{}
}

func backupStatusValue(st backup.Status) api.BackupStatus {
	v := api.BackupStatus{Available: st.Available, Encrypted: st.Encrypted, NextRunAt: st.NextRunAt,
		Settings: api.BackupSettings{Enabled: st.Settings.Enabled, Time: st.Settings.Time,
			KeepDaily: int32(st.Settings.KeepDaily), KeepWeekly: int32(st.Settings.KeepWeekly)},
		SettingsSource: api.BackupStatusSettingsSourceAdmin, Runs: make([]api.BackupRun, len(st.Runs))}
	if st.FromDefaults {
		v.SettingsSource = api.BackupStatusSettingsSourceConfiguration
	}
	if st.Reason != "" {
		v.UnavailableReason = &st.Reason
	}
	if st.Target != "" {
		v.Target = &st.Target
	}
	if st.LastSuccess != nil {
		r := backupRunValue(*st.LastSuccess)
		v.LastSuccess = &r
	}
	for i, r := range st.Runs {
		v.Runs[i] = backupRunValue(r)
	}
	return v
}

func backupRunValue(r backup.Run) api.BackupRun {
	return api.BackupRun{Id: r.ID, Trigger: api.BackupRunTrigger(r.Trigger), State: api.BackupRunState(r.State), Archive: r.Archive,
		Bytes: r.Bytes, Tables: r.Tables, Attachments: r.Attachments, Error: r.Error, CreatedAt: r.CreatedAt,
		StartedAt: r.StartedAt, FinishedAt: r.FinishedAt}
}

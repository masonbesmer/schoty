package httpserver

import (
	"context"
	"time"

	"schoty/internal/api"
	"schoty/internal/tenancy"

	"github.com/oapi-codegen/nullable"
)

// notificationProblem maps an error of the notification operations.
func (h *handlers) notificationProblem(ctx context.Context, err error) (int, api.Problem) {
	return h.fieldsProblem(ctx, err, "Check the notification settings.")
}

func notificationValue(n tenancy.Notification) api.Notification {
	v := api.Notification{Id: n.ID, Kind: api.NotificationKind(n.Kind), IssueId: n.IssueID, IssueKey: n.IssueKey, IssueTitle: n.IssueTitle,
		ActorId: n.ActorID, ActorName: n.ActorName, CommentId: n.CommentID, Message: n.Message, CreatedAt: n.CreatedAt.UTC()}
	utc := func(t *time.Time) *time.Time {
		if t == nil {
			return nil
		}
		at := t.UTC()
		return &at
	}
	v.ReadAt, v.SnoozedUntil, v.ArchivedAt = utc(n.ReadAt), utc(n.SnoozedUntil), utc(n.ArchivedAt)
	return v
}

// notificationChange reads what a request changes about notifications (ADR 0212): an omitted field stays, a null
// snoozedUntil ends the snooze.
func notificationChange(read *bool, until nullable.Nullable[time.Time], archived *bool) tenancy.NotificationChange {
	change := tenancy.NotificationChange{Read: read, Archived: archived}
	if until.IsNull() {
		change.Snooze = true
	} else if at, err := until.Get(); err == nil {
		change.Snooze, change.Until = true, &at
	}
	return change
}

func (h *handlers) ListNotifications(ctx context.Context, req api.ListNotificationsRequestObject) (api.ListNotificationsResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ListNotificationsdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	filter := tenancy.NotificationFilter{UnreadOnly: req.Params.Unread != nil && *req.Params.Unread, Kind: (*string)(req.Params.Kind), State: (*string)(req.Params.State)}
	page, err := h.tenancy.ListNotifications(ctx, p.UserID, req.Workspace, filter, req.Params.Cursor, pageLimit(req.Params.Limit))
	if code, problem := h.notificationProblem(ctx, err); code != 0 {
		return api.ListNotificationsdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	out := api.NotificationPage{Items: make([]api.Notification, len(page.Items)), NextCursor: page.NextCursor, UnreadCount: page.Unread, KindUnreadCount: page.KindUnread,
		Total: &page.Total}
	if page.NextReturn != nil {
		at := page.NextReturn.UTC()
		out.NextReturnAt = &at
	}
	for i, n := range page.Items {
		out.Items[i] = notificationValue(n)
	}
	return api.ListNotifications200JSONResponse(out), nil
}

func (h *handlers) MarkNotification(ctx context.Context, req api.MarkNotificationRequestObject) (api.MarkNotificationResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.MarkNotificationdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	n, err := h.tenancy.ChangeNotification(ctx, p.UserID, req.Workspace, req.Notification, notificationChange(req.Body.Read, req.Body.SnoozedUntil, req.Body.Archived))
	if code, problem := h.notificationProblem(ctx, err); code != 0 {
		return api.MarkNotificationdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.MarkNotification200JSONResponse(notificationValue(n)), nil
}

func (h *handlers) MarkNotifications(ctx context.Context, req api.MarkNotificationsRequestObject) (api.MarkNotificationsResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.MarkNotificationsdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	n, err := h.tenancy.ChangeNotifications(ctx, p.UserID, req.Workspace, req.Body.Ids, notificationChange(req.Body.Read, req.Body.SnoozedUntil, req.Body.Archived))
	if code, problem := h.notificationProblem(ctx, err); code != 0 {
		return api.MarkNotificationsdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.MarkNotifications200JSONResponse{Updated: n}, nil
}

func (h *handlers) MarkAllNotificationsRead(ctx context.Context, req api.MarkAllNotificationsReadRequestObject) (api.MarkAllNotificationsReadResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.MarkAllNotificationsReaddefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	n, err := h.tenancy.MarkAllNotificationsRead(ctx, p.UserID, req.Workspace, (*string)(req.Params.Kind), (*string)(req.Params.State))
	if code, problem := h.notificationProblem(ctx, err); code != 0 {
		return api.MarkAllNotificationsReaddefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.MarkAllNotificationsRead200JSONResponse{Updated: n}, nil
}

func (h *handlers) GetNotificationPreferences(ctx context.Context, req api.GetNotificationPreferencesRequestObject) (api.GetNotificationPreferencesResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.GetNotificationPreferencesdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	items, err := h.tenancy.NotificationPreferences(ctx, p.UserID, req.Workspace)
	if code, problem := h.notificationProblem(ctx, err); code != 0 {
		return api.GetNotificationPreferencesdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.GetNotificationPreferences200JSONResponse{Items: items, EmailAvailable: h.tenancy.EmailEnabled(), PushAvailable: new(h.tenancy.PushEnabled())}, nil
}

func (h *handlers) SetNotificationPreferences(ctx context.Context, req api.SetNotificationPreferencesRequestObject) (api.SetNotificationPreferencesResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.SetNotificationPreferencesdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	items, err := h.tenancy.SetNotificationPreferences(ctx, p.UserID, req.Workspace, req.Body.Items)
	if code, problem := h.notificationProblem(ctx, err); code != 0 {
		return api.SetNotificationPreferencesdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.SetNotificationPreferences200JSONResponse{Items: items, EmailAvailable: h.tenancy.EmailEnabled(), PushAvailable: new(h.tenancy.PushEnabled())}, nil
}

func (h *handlers) ListNotificationRules(ctx context.Context, req api.ListNotificationRulesRequestObject) (api.ListNotificationRulesResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ListNotificationRulesdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	items, err := h.tenancy.NotificationRules(ctx, p.UserID, req.Workspace)
	if code, problem := h.notificationProblem(ctx, err); code != 0 {
		return api.ListNotificationRulesdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.ListNotificationRules200JSONResponse{Items: items}, nil
}

func (h *handlers) SetNotificationRule(ctx context.Context, req api.SetNotificationRuleRequestObject) (api.SetNotificationRuleResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.SetNotificationRuledefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	err := h.tenancy.SetNotificationRule(ctx, p.UserID, req.Workspace, req.Project, &req.Body.Level)
	if code, problem := h.notificationProblem(ctx, err); code != 0 {
		return api.SetNotificationRuledefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.SetNotificationRule200JSONResponse{ProjectId: req.Project, Level: req.Body.Level}, nil
}

func (h *handlers) DeleteNotificationRule(ctx context.Context, req api.DeleteNotificationRuleRequestObject) (api.DeleteNotificationRuleResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.DeleteNotificationRuledefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	err := h.tenancy.SetNotificationRule(ctx, p.UserID, req.Workspace, req.Project, nil)
	if code, problem := h.notificationProblem(ctx, err); code != 0 {
		return api.DeleteNotificationRuledefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.DeleteNotificationRule204Response{}, nil
}

func (h *handlers) GetIssueWatch(ctx context.Context, req api.GetIssueWatchRequestObject) (api.GetIssueWatchResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.GetIssueWatchdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	watching, err := h.tenancy.IssueWatch(ctx, p.UserID, req.Workspace, req.Issue, nil)
	if code, problem := h.notificationProblem(ctx, err); code != 0 {
		return api.GetIssueWatchdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.GetIssueWatch200JSONResponse{Watching: watching}, nil
}

func (h *handlers) WatchIssue(ctx context.Context, req api.WatchIssueRequestObject) (api.WatchIssueResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.WatchIssuedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	watching, err := h.tenancy.IssueWatch(ctx, p.UserID, req.Workspace, req.Issue, new(true))
	if code, problem := h.notificationProblem(ctx, err); code != 0 {
		return api.WatchIssuedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.WatchIssue200JSONResponse{Watching: watching}, nil
}

func (h *handlers) UnwatchIssue(ctx context.Context, req api.UnwatchIssueRequestObject) (api.UnwatchIssueResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.UnwatchIssuedefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	watching, err := h.tenancy.IssueWatch(ctx, p.UserID, req.Workspace, req.Issue, new(false))
	if code, problem := h.notificationProblem(ctx, err); code != 0 {
		return api.UnwatchIssuedefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.UnwatchIssue200JSONResponse{Watching: watching}, nil
}

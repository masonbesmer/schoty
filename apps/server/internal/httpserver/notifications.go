package httpserver

import (
	"context"

	"schoty/internal/api"
	"schoty/internal/tenancy"
)

func notificationValue(n tenancy.Notification) api.Notification {
	v := api.Notification{Id: n.ID, Kind: api.NotificationKind(n.Kind), IssueId: n.IssueID, IssueKey: n.IssueKey, IssueTitle: n.IssueTitle,
		ActorId: n.ActorID, ActorName: n.ActorName, CommentId: n.CommentID, Message: n.Message, CreatedAt: n.CreatedAt.UTC()}
	if n.ReadAt != nil {
		at := n.ReadAt.UTC()
		v.ReadAt = &at
	}
	return v
}

func (h *handlers) ListNotifications(ctx context.Context, req api.ListNotificationsRequestObject) (api.ListNotificationsResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.ListNotificationsdefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	filter := tenancy.NotificationFilter{UnreadOnly: req.Params.Unread != nil && *req.Params.Unread, Kind: (*string)(req.Params.Kind)}
	page, err := h.tenancy.ListNotifications(ctx, p.UserID, req.Org, filter, req.Params.Cursor, pageLimit(req.Params.Limit))
	if code, problem := h.fieldProblem(ctx, err); code != 0 {
		return api.ListNotificationsdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	out := api.NotificationPage{Items: make([]api.Notification, len(page.Items)), NextCursor: page.NextCursor, UnreadCount: page.Unread}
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
	n, err := h.tenancy.MarkNotification(ctx, p.UserID, req.Org, req.Notification, req.Body.Read)
	if code, problem := h.fieldProblem(ctx, err); code != 0 {
		return api.MarkNotificationdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.MarkNotification200JSONResponse(notificationValue(n)), nil
}

func (h *handlers) MarkAllNotificationsRead(ctx context.Context, req api.MarkAllNotificationsReadRequestObject) (api.MarkAllNotificationsReadResponseObject, error) {
	p, problem, status := h.signedIn(ctx)
	if problem != nil {
		return api.MarkAllNotificationsReaddefaultApplicationProblemPlusJSONResponse{StatusCode: status, Body: *problem}, nil
	}
	n, err := h.tenancy.MarkAllNotificationsRead(ctx, p.UserID, req.Org)
	if code, problem := h.fieldProblem(ctx, err); code != 0 {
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
	items, err := h.tenancy.NotificationPreferences(ctx, p.UserID, req.Org)
	if code, problem := h.fieldProblem(ctx, err); code != 0 {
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
	items, err := h.tenancy.SetNotificationPreferences(ctx, p.UserID, req.Org, req.Body.Items)
	if code, problem := h.fieldProblem(ctx, err); code != 0 {
		return api.SetNotificationPreferencesdefaultApplicationProblemPlusJSONResponse{StatusCode: code, Body: problem}, nil
	} else if err != nil {
		return nil, err
	}
	return api.SetNotificationPreferences200JSONResponse{Items: items, EmailAvailable: h.tenancy.EmailEnabled(), PushAvailable: new(h.tenancy.PushEnabled())}, nil
}

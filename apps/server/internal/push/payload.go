package push

import (
	"encoding/json"
	"strings"
	"time"
)

// AlertPayload is a notification push: a localized title key chosen by kind, the unread
// badge, the workspace as thread, and opaque identifiers. No issue text, names or URLs.
func AlertPayload(kind string, unread int64, instance, workspace, notification string) []byte {
	b, _ := json.Marshal(map[string]any{
		"aps": map[string]any{
			"alert":     map[string]string{"title-loc-key": "SCHOTY_NOTIFICATION_" + strings.ToUpper(kind)},
			"badge":     unread,
			"thread-id": workspace,
		},
		"schoty": map[string]string{"instance": instance, "workspace": workspace, "notification": notification},
	})
	return b
}

// LiveActivityPayload is an agent run Live Activity update, or its end (with a dismissal
// date) on a terminal state. The content state carries only the state, stage counts and
// the change time in seconds since 2001-01-01 UTC, which ActivityKit's default Date
// decoding (JSONDecoder's deferredToDate) reads as a Date.
func LiveActivityPayload(state string, stagesDone, stagesTotal int, updatedAt time.Time, end bool, now time.Time) []byte {
	aps := map[string]any{
		"timestamp": now.Unix(),
		"event":     "update",
		"content-state": map[string]any{"state": state, "stagesDone": stagesDone, "stagesTotal": stagesTotal,
			"updatedAt": updatedAt.Unix() - referenceDate},
	}
	if end {
		aps["event"] = "end"
		aps["dismissal-date"] = now.Add(LiveActivityDismissal).Unix()
	}
	b, _ := json.Marshal(map[string]any{"aps": aps})
	return b
}

// referenceDate is 2001-01-01T00:00:00Z in Unix seconds (Foundation's reference date).
const referenceDate = 978307200

// LiveActivityDismissal is how long an ended run stays on the Lock Screen.
const LiveActivityDismissal = time.Hour

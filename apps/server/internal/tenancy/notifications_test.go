package tenancy

import (
	"errors"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"
)

// The contract allows one preference per kind in a PUT; it must follow the kind list.
func TestPreferenceLimitMatchesKinds(t *testing.T) {
	raw, err := os.ReadFile("../../../../packages/api-contract/openapi.yaml")
	if err != nil {
		t.Fatal(err)
	}
	spec := string(raw)
	op := strings.Index(spec, "operationId: setNotificationPreferences")
	end := strings.Index(spec[op:], "responses:")
	if op < 0 || end < 0 {
		t.Fatal("setNotificationPreferences not found")
	}
	if want := "maxItems: " + strconv.Itoa(len(NotificationKinds)); !strings.Contains(spec[op:op+end], want) {
		t.Fatalf("request schema lacks %q", want)
	}
	for _, kind := range NotificationKinds {
		if _, ok := notificationDefaults[kind]; !ok {
			t.Errorf("no defaults for %s", kind)
		}
	}
}

// The list's state filter follows the contract's NotificationState values (ADR 0212).
func TestNotificationStatesMatchContract(t *testing.T) {
	raw, err := os.ReadFile("../../../../packages/api-contract/openapi.yaml")
	if err != nil {
		t.Fatal(err)
	}
	spec := string(raw)
	at := strings.Index(spec, "    NotificationState:\n")
	if at < 0 || !strings.Contains(spec[at:at+200], "enum: ["+strings.Join(NotificationStates, ", ")+"]") {
		t.Fatalf("NotificationState in the contract differs from %v", NotificationStates)
	}
	for _, state := range NotificationStates {
		if _, err := notificationState(&state); err != nil {
			t.Errorf("%s: %v", state, err)
		}
	}
	if _, err := notificationState(new("later")); err == nil {
		t.Error("an unknown state is accepted")
	}
}

// Snooze and archive (ADR 0212): what a change stores, at a given time.
func TestNotificationChangeApply(t *testing.T) {
	now := time.Date(2026, 12, 29, 12, 0, 0, 0, time.UTC)
	before, later, earlier := now.Add(-time.Hour), now.Add(time.Hour), now.Add(-2*time.Hour)
	yes, no := true, false
	for _, c := range []struct {
		name   string
		row    notificationRow
		change NotificationChange
		want   notificationRow
	}{
		{"read stamps now", notificationRow{}, NotificationChange{Read: &yes}, notificationRow{read: &now}},
		{"read again keeps the first time", notificationRow{read: &before}, NotificationChange{Read: &yes}, notificationRow{read: &before}},
		{"unread", notificationRow{read: &before}, NotificationChange{Read: &no}, notificationRow{}},
		{"snooze keeps the read state", notificationRow{read: &before}, NotificationChange{Snooze: true, Until: &later}, notificationRow{read: &before, snoozed: &later}},
		{"snoozing ends an archive", notificationRow{archived: &before}, NotificationChange{Snooze: true, Until: &later}, notificationRow{snoozed: &later}},
		{"ending a snooze restores what was", notificationRow{read: &before, snoozed: &later}, NotificationChange{Snooze: true}, notificationRow{read: &before}},
		{"archiving ends a snooze", notificationRow{snoozed: &later}, NotificationChange{Archived: &yes}, notificationRow{archived: &now}},
		{"archiving again keeps the first time", notificationRow{archived: &before}, NotificationChange{Archived: &yes}, notificationRow{archived: &before}},
		{"back to the inbox", notificationRow{read: &before, archived: &before}, NotificationChange{Archived: &no}, notificationRow{read: &before}},
		{"reading while snoozed still comes back unread", notificationRow{snoozed: &later}, NotificationChange{Read: &yes}, notificationRow{read: &now, snoozed: &later}},
		// A snooze that ended after the last read made it unread; reading it now reads it, and the ended snooze is dropped.
		{"an ended snooze is folded in", notificationRow{read: &earlier, snoozed: &before}, NotificationChange{Read: &yes}, notificationRow{read: &now}},
		{"an ended snooze before the read leaves it read", notificationRow{read: &before, snoozed: &earlier}, NotificationChange{Archived: &yes}, notificationRow{read: &before, archived: &now}},
	} {
		if got := c.change.apply(c.row, now); !got.same(c.want) {
			t.Errorf("%s: got %+v, want %+v", c.name, got, c.want)
		}
	}
}

func TestNotificationChangeCheck(t *testing.T) {
	now := time.Date(2026, 12, 29, 12, 0, 0, 0, time.UTC)
	yes := true
	past, soon, far := now.Add(-time.Minute), now.Add(time.Minute), now.Add(367*24*time.Hour)
	for _, c := range []struct {
		change NotificationChange
		field  string
	}{
		{NotificationChange{}, "read"},
		{NotificationChange{Snooze: true, Until: &past}, "snoozedUntil"},
		{NotificationChange{Snooze: true, Until: &now}, "snoozedUntil"},
		{NotificationChange{Snooze: true, Until: &far}, "snoozedUntil"},
		{NotificationChange{Snooze: true, Until: &soon, Archived: &yes}, "archived"},
		{NotificationChange{Snooze: true, Until: &soon}, ""},
		{NotificationChange{Snooze: true, Archived: &yes}, ""},
		{NotificationChange{Read: &yes}, ""},
	} {
		err := c.change.check(now)
		var field IssueFieldError
		switch {
		case errors.As(err, &field):
			if field.Field != c.field {
				t.Errorf("%+v: refused on %q, want %q", c.change, field.Field, c.field)
			}
		case err != nil || c.field != "":
			t.Errorf("%+v: %v, want a refusal on %q", c.change, err, c.field)
		}
	}
}

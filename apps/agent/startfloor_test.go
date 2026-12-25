package main

import (
	"strings"
	"testing"
)

// The default build (what releases ship) keeps the one-minute floor on the start timeout;
// only the schoty_test_short_timeouts tag lowers it (ADR 0200).
func TestStartTimeoutFloor(t *testing.T) {
	if minStartTimeoutSeconds != 60 {
		t.Fatalf("default build: floor %d, want 60", minStartTimeoutSeconds)
	}
	for _, c := range []struct {
		seconds int
		ok      bool
	}{{59, false}, {2, false}, {60, true}, {900, true}, {maxRemoteTimeout + 1, false}} {
		cfg := &Config{Executor: "self_hosted", SelfHosted: &SelfHosted{StartTimeoutSeconds: c.seconds}}
		var got []string
		cfg.checkSelfHosted(func(field string, err error) { got = append(got, field+": "+err.Error()) })
		rejected := strings.Contains(strings.Join(got, "\n"), "selfHosted.startTimeoutSeconds: between 60 and ")
		if rejected == c.ok {
			t.Errorf("startTimeoutSeconds %d: rejected %v, want %v (%v)", c.seconds, rejected, !c.ok, got)
		}
	}
}

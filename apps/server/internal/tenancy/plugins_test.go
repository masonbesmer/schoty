package tenancy

import (
	"testing"
	"time"
)

// A webhook job that finds its install's lock taken backs off (V6-7 F2).
func TestLockMissSnooze(t *testing.T) {
	for metadata, want := range map[string]time.Duration{
		`{}`: time.Second, `{"snoozes": 1}`: 2 * time.Second, `{"snoozes": 3}`: 8 * time.Second,
		`{"snoozes": 6}`: time.Minute, `{"snoozes": 500}`: time.Minute, `{"snoozes": -4}`: time.Second, ``: time.Second,
	} {
		if got := lockMissSnooze([]byte(metadata)); got != want {
			t.Errorf("%s: %s, want %s", metadata, got, want)
		}
	}
}

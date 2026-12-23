package realtime

import (
	"testing"
	"time"
)

// P26-013: a burst goes through at once, then one message an interval; quiet time earns the burst back.
func TestPace(t *testing.T) {
	p := newPace(3, 200*time.Millisecond)
	now := p.last
	for i := range 3 {
		if d := p.delay(now); d != 0 {
			t.Fatalf("message %d of the burst waits %v", i, d)
		}
	}
	if d := p.delay(now); d != 200*time.Millisecond {
		t.Errorf("after the burst: %v", d)
	}
	if d := p.delay(now.Add(200 * time.Millisecond)); d != 200*time.Millisecond {
		t.Errorf("one interval later: %v", d)
	}
	now = now.Add(time.Hour)
	for i := range 3 {
		if d := p.delay(now); d != 0 {
			t.Errorf("message %d after an hour waits %v", i, d)
		}
	}
	if d := p.delay(now); d == 0 {
		t.Error("an idle hour earned more than the burst")
	}
}

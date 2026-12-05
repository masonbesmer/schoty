package ratelimit

import (
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestReserveAndRelease(t *testing.T) {
	l := New(3, time.Minute)
	for range 3 {
		if !l.Allow("k") {
			t.Fatal("within the limit")
		}
	}
	if l.Allow("k") || !l.Blocked("k") {
		t.Fatal("over the limit")
	}
	l.Release("k")
	l.Release("k")
	if l.Blocked("k") || !l.Allow("k") {
		t.Fatal("released attempts are available again")
	}
	l.Release("unknown") // no window: no effect
	if l.Blocked("unknown") {
		t.Fatal("releasing an unknown key")
	}
}

func TestReleaseAfterWindowDoesNotCredit(t *testing.T) {
	now := time.Unix(0, 0)
	l := New(1, time.Minute)
	l.now = func() time.Time { return now }
	l.Allow("k")
	now = now.Add(time.Minute)
	l.Release("k")
	if !l.Allow("k") || l.Allow("k") {
		t.Fatal("a new window allows exactly max")
	}
}

func TestParallelReservationsNeverExceedMax(t *testing.T) {
	l := New(5, time.Minute)
	var allowed atomic.Int32
	var wg sync.WaitGroup
	for range 100 {
		wg.Go(func() {
			if l.Allow("k") {
				allowed.Add(1)
			}
		})
	}
	wg.Wait()
	if allowed.Load() != 5 {
		t.Fatalf("allowed %d, want 5", allowed.Load())
	}
}

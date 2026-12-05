package ratelimit

import (
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestReserveAndGiveBack(t *testing.T) {
	l := New(3, time.Minute)
	var giveBacks []func()
	for range 3 {
		ok, giveBack := l.Reserve("k")
		if !ok {
			t.Fatal("within the limit")
		}
		giveBacks = append(giveBacks, giveBack)
	}
	if l.Allow("k") || !l.Blocked("k") {
		t.Fatal("over the limit")
	}
	giveBacks[0]()
	giveBacks[0]() // a second call gives nothing more back
	giveBacks[1]()
	if l.Blocked("k") || !l.Allow("k") || l.Allow("k") {
		t.Fatal("exactly the attempts given back are available again")
	}
}

func TestGiveBackAfterWindowDoesNotCreditTheNext(t *testing.T) {
	now := time.Unix(0, 0)
	l := New(1, time.Minute)
	l.now = func() time.Time { return now }
	_, giveBack := l.Reserve("k")
	now = now.Add(time.Minute)
	if !l.Allow("k") {
		t.Fatal("a new window allows max")
	}
	giveBack() // belongs to the old window
	if l.Allow("k") {
		t.Fatal("the old reservation credited the new window")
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

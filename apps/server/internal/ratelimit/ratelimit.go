// Package ratelimit holds the in-process fixed-window limiter used for sign-in, MFA,
// webhooks, and manual GitHub refreshes.
package ratelimit

import (
	"sync"
	"time"
)

// Limiter is a fixed-window counter per key (login per IP and per account). In-process:
// Schoty runs as one app instance per database; a multi-replica deployment needs a shared store.
type Limiter struct {
	mu     sync.Mutex
	max    int
	window time.Duration
	hits   map[string]*window
	now    func() time.Time
}

type window struct {
	start time.Time
	n     int
}

func New(max int, per time.Duration) *Limiter {
	return &Limiter{max: max, window: per, hits: map[string]*window{}, now: time.Now}
}

// Blocked reports whether key has used up its window without recording an attempt.
func (l *Limiter) Blocked(key string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	w := l.hits[key]
	return w != nil && l.now().Sub(w.start) < l.window && w.n >= l.max
}

// Allow records an attempt and reports whether it is within the limit.
func (l *Limiter) Allow(key string) bool {
	ok, _ := l.Reserve(key)
	return ok
}

// Reserve records an attempt like Allow and returns a function that gives it back while the
// same window is current: callers reserve before an expensive check and give the attempt
// back when it succeeded, so parallel attempts cannot exceed the limit. Giving back after
// the window rolled over does nothing, so it never credits the next window.
func (l *Limiter) Reserve(key string) (ok bool, giveBack func()) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	if len(l.hits) > 50_000 { // bound memory under spraying; drop expired windows
		for k, w := range l.hits {
			if now.Sub(w.start) >= l.window {
				delete(l.hits, k)
			}
		}
	}
	w := l.hits[key]
	if w == nil || now.Sub(w.start) >= l.window {
		w = &window{start: now}
		l.hits[key] = w
	}
	w.n++
	given := false
	return w.n <= l.max, func() {
		l.mu.Lock()
		defer l.mu.Unlock()
		if !given && l.hits[key] == w && w.n > 0 && l.now().Sub(w.start) < l.window {
			given = true
			w.n--
		}
	}
}

package identity

import (
	"sync"
	"time"
)

// HoldArgonSlots takes every Argon2id slot, so any password hash or verification blocks until
// the returned function (idempotent) frees them (finding ID-2 tests: work that returns while they are held
// did not hash).
func HoldArgonSlots() (free func()) {
	for range cap(argonSlots) {
		argonSlots <- struct{}{}
	}
	return sync.OnceFunc(func() {
		for range cap(argonSlots) {
			<-argonSlots
		}
	})
}

// SetReauthLimits replaces the per-minute re-authentication limit and the per-account sign-in
// cap, so tests reach the long-window limits without waiting (finding ID-5 tests).
func (s *Service) SetReauthLimits(perMinute, account int) {
	s.loginUser = NewLimiter(perMinute, time.Minute)
	s.loginAcct = NewLimiter(account, 15*time.Minute)
}

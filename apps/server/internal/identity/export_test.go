package identity

import "time"

// ArgonOps reports how many password hash and verify operations ran (finding ID-2 tests).
func ArgonOps() int64 { return argonOps.Load() }

// SetReauthLimits replaces the per-minute re-authentication limit and the per-account sign-in
// cap, so tests reach the long-window limits without waiting (finding ID-5 tests).
func (s *Service) SetReauthLimits(perMinute, account int) {
	s.loginUser = NewLimiter(perMinute, time.Minute)
	s.loginAcct = NewLimiter(account, 15*time.Minute)
}

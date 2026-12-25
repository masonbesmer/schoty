//go:build integration

package identity_test

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"schoty/internal/db/dbtest"
	"schoty/internal/identity"
)

// ID-2: setup, invitation and reset links are checked before the password is hashed (every
// Argon2id slot is held, so a hash would block until the deadline), and the three endpoints
// share a per-address limit.
func TestCredentialLinksCheckedBeforeHashing(t *testing.T) {
	// Serial (ADR 0200): holds every Argon2id slot of the process.
	d := dbtest.New(t)
	s := identity.New(d.App)
	held, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	ctx := held
	free := identity.HoldArgonSlots()
	t.Cleanup(func() { free() })
	if _, err := s.Setup(ctx, meta("10.0.0.2"), "guessed-token", "a@example.com", "A", pw); !errors.Is(err, identity.ErrBadSetupToken) {
		t.Fatalf("setup with a bad token: %v", err)
	}
	if _, err := s.RedeemInvite(ctx, meta("10.0.0.2"), "guessed-token", "A", pw); !errors.Is(err, identity.ErrInvalidToken) {
		t.Fatalf("invite with a bad token: %v", err)
	}
	if err := s.ResetPassword(ctx, meta("10.0.0.2"), "guessed-token", pw); !errors.Is(err, identity.ErrInvalidToken) {
		t.Fatalf("reset with a bad token: %v", err)
	}
	free()
	ctx = context.Background()
	admin := setupAdmin(t, s)
	ap, _ := s.Authenticate(ctx, admin.Secret)
	inv, err := s.CreateInvite(ctx, meta("10.0.0.1"), ap, "used@example.com")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.RedeemInvite(ctx, meta("10.0.0.2"), inv.Token, "Used", pw); err != nil {
		t.Fatal(err)
	}
	free = identity.HoldArgonSlots()
	t.Cleanup(free)
	ctx = held
	if _, err := s.Setup(ctx, meta("10.0.0.2"), "guessed-token", "b@example.com", "B", pw); !errors.Is(err, identity.ErrSetupDone) {
		t.Fatalf("setup after completion: %v", err)
	}
	if _, err := s.RedeemInvite(ctx, meta("10.0.0.2"), inv.Token, "Again", pw); !errors.Is(err, identity.ErrInvalidToken) {
		t.Fatalf("used invite: %v", err)
	}
	free()
	ctx = context.Background()

	// 20 attempts a minute per address across setup, invitations and resets.
	for i := range 20 {
		if err := s.ResetPassword(ctx, meta("10.0.0.3"), "guessed-token", pw); !errors.Is(err, identity.ErrInvalidToken) {
			t.Fatalf("attempt %d: %v", i, err)
		}
	}
	if err := s.ResetPassword(ctx, meta("10.0.0.3"), "guessed-token", pw); !errors.Is(err, identity.ErrRateLimited) {
		t.Fatalf("reset over the limit: %v", err)
	}
	if _, err := s.RedeemInvite(ctx, meta("10.0.0.3"), "guessed-token", "A", pw); !errors.Is(err, identity.ErrRateLimited) {
		t.Fatalf("invite over the limit: %v", err)
	}
	if _, err := s.Setup(ctx, meta("10.0.0.3"), "guessed-token", "c@example.com", "C", pw); !errors.Is(err, identity.ErrRateLimited) {
		t.Fatalf("setup over the limit: %v", err)
	}
	if err := s.ResetPassword(ctx, meta("10.0.0.4"), "guessed-token", pw); !errors.Is(err, identity.ErrInvalidToken) {
		t.Fatalf("another address: %v", err)
	}
}

// ID-4: attempts are reserved before the hash, so parallel guesses cannot exceed the
// per-account-and-address limit (5), and a successful sign-in gives its attempt back.
func TestParallelLoginGuessesStayWithinLimits(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	s := identity.New(d.App)
	ctx := context.Background()
	setupAdmin(t, s)
	var invalid, limited atomic.Int32
	var wg sync.WaitGroup
	for range 20 {
		wg.Go(func() {
			_, err := s.Login(ctx, meta("10.0.0.5"), "admin@example.com", "a wrong password guess")
			switch {
			case errors.Is(err, identity.ErrInvalidLogin):
				invalid.Add(1)
			case errors.Is(err, identity.ErrRateLimited):
				limited.Add(1)
			default:
				t.Errorf("unexpected %v", err)
			}
		})
	}
	wg.Wait()
	if invalid.Load() != 5 || limited.Load() != 15 {
		t.Fatalf("checked %d guesses, limited %d", invalid.Load(), limited.Load())
	}
	if _, err := s.Login(ctx, meta("10.0.0.5"), "admin@example.com", pw); !errors.Is(err, identity.ErrRateLimited) {
		t.Fatalf("correct password while limited: %v", err)
	}

	// From another address: 4 failures, a success (given back), one more failure is still
	// checked, the next is limited.
	for range 4 {
		if _, err := s.Login(ctx, meta("10.0.0.6"), "admin@example.com", "a wrong password guess"); !errors.Is(err, identity.ErrInvalidLogin) {
			t.Fatal(err)
		}
	}
	if _, err := s.Login(ctx, meta("10.0.0.6"), "admin@example.com", pw); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Login(ctx, meta("10.0.0.6"), "admin@example.com", "a wrong password guess"); !errors.Is(err, identity.ErrInvalidLogin) {
		t.Fatalf("fifth failure: %v", err)
	}
	if _, err := s.Login(ctx, meta("10.0.0.6"), "admin@example.com", "a wrong password guess"); !errors.Is(err, identity.ErrRateLimited) {
		t.Fatalf("sixth failure: %v", err)
	}
}

// ID-5: re-authentication failures are capped at 30 an hour and count toward the account's
// sign-in cap; successes are given back.
func TestReauthenticationLongWindowCap(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	s := identity.New(d.App)
	ctx := context.Background()
	admin := setupAdmin(t, s)
	p, _ := s.Authenticate(ctx, admin.Secret)
	s.SetReauthLimits(1000, 1000)
	for i := range 29 {
		if err := s.Reauthenticate(ctx, meta("10.0.0.1"), p, "a wrong password guess"); !errors.Is(err, identity.ErrInvalidLogin) {
			t.Fatalf("failure %d: %v", i, err)
		}
	}
	if err := s.Reauthenticate(ctx, meta("10.0.0.1"), p, pw); err != nil {
		t.Fatalf("success within the cap: %v", err)
	}
	if err := s.Reauthenticate(ctx, meta("10.0.0.1"), p, "a wrong password guess"); !errors.Is(err, identity.ErrInvalidLogin) {
		t.Fatalf("30th failure: %v", err)
	}
	if err := s.Reauthenticate(ctx, meta("10.0.0.1"), p, pw); !errors.Is(err, identity.ErrRateLimited) {
		t.Fatalf("over the hourly cap: %v", err)
	}

	// Failures count toward the account's sign-in cap.
	other := identity.New(d.App)
	op, _ := other.Authenticate(ctx, admin.Secret)
	other.SetReauthLimits(1000, 3)
	for range 3 {
		if err := other.Reauthenticate(ctx, meta("10.0.0.1"), op, "a wrong password guess"); !errors.Is(err, identity.ErrInvalidLogin) {
			t.Fatal(err)
		}
	}
	if _, err := other.Login(ctx, meta("10.0.0.7"), "admin@example.com", pw); !errors.Is(err, identity.ErrRateLimited) {
		t.Fatalf("sign-in after re-authentication failures: %v", err)
	}
}

// A02-9: confirming the right password does not use up the 5-a-minute re-authentication limit;
// wrong ones still do.
func TestReauthenticationCountsOnlyFailures(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	s := identity.New(d.App)
	ctx := context.Background()
	admin := setupAdmin(t, s)
	p, _ := s.Authenticate(ctx, admin.Secret)
	for i := range 8 {
		if err := s.Reauthenticate(ctx, meta("10.0.0.1"), p, pw); err != nil {
			t.Fatalf("correct confirmation %d: %v", i, err)
		}
	}
	for i := range 5 {
		if err := s.Reauthenticate(ctx, meta("10.0.0.1"), p, "a wrong password guess"); !errors.Is(err, identity.ErrInvalidLogin) {
			t.Fatalf("failure %d: %v", i, err)
		}
	}
	if err := s.Reauthenticate(ctx, meta("10.0.0.1"), p, pw); !errors.Is(err, identity.ErrRateLimited) {
		t.Fatalf("after five failures: %v", err)
	}
}

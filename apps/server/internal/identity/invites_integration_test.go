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

func TestInviteLifecycle(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	s := identity.New(d.App)
	ctx := context.Background()
	admin := setupAdmin(t, s)
	ap, _ := s.Authenticate(ctx, admin.Secret)

	if _, err := s.CreateInvite(ctx, meta("10.0.0.1"), ap, "admin@example.com"); !errors.Is(err, identity.ErrEmailTaken) {
		t.Fatalf("invite existing user: %v", err)
	}
	inv, err := s.CreateInvite(ctx, meta("10.0.0.1"), ap, "New.User@Example.com")
	if err != nil {
		t.Fatal(err)
	}
	// Concurrent redemption: exactly one account.
	var wins atomic.Int32
	var wg sync.WaitGroup
	var winner identity.SessionResult
	var mu sync.Mutex
	for range 8 {
		wg.Go(func() {
			r, err := s.RedeemInvite(ctx, meta("10.0.0.9"), inv.Token, "New User", pw)
			if err == nil {
				wins.Add(1)
				mu.Lock()
				winner = r
				mu.Unlock()
			} else if !errors.Is(err, identity.ErrInvalidToken) {
				t.Errorf("unexpected %v", err)
			}
		})
	}
	wg.Wait()
	if wins.Load() != 1 || winner.User.Email != "new.user@example.com" {
		t.Fatalf("wins=%d user=%+v", wins.Load(), winner.User)
	}
	// A non-admin cannot invite or list.
	up, _ := s.Authenticate(ctx, winner.Secret)
	if _, err := s.CreateInvite(ctx, meta("10.0.0.9"), up, "x@example.com"); !errors.Is(err, identity.ErrForbidden) {
		t.Fatalf("non-admin invite: %v", err)
	}
	if _, err := s.Invites(ctx, up, nil, 100); !errors.Is(err, identity.ErrForbidden) {
		t.Fatal("non-admin listed invites")
	}
	// Revoked and expired invites cannot be redeemed.
	inv2, _ := s.CreateInvite(ctx, meta("10.0.0.1"), ap, "second@example.com")
	if err := s.RevokeInvite(ctx, meta("10.0.0.1"), ap, inv2.Invite.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.RedeemInvite(ctx, meta("10.0.0.9"), inv2.Token, "S", pw); !errors.Is(err, identity.ErrInvalidToken) {
		t.Fatal("revoked invite redeemed")
	}
	inv3, _ := s.CreateInvite(ctx, meta("10.0.0.1"), ap, "third@example.com")
	_, _ = d.Owner.Exec(ctx, `UPDATE invites SET expires_at = now() - interval '1 second' WHERE id = $1`, inv3.Invite.ID)
	if _, err := s.RedeemInvite(ctx, meta("10.0.0.9"), inv3.Token, "T", pw); !errors.Is(err, identity.ErrInvalidToken) {
		t.Fatal("expired invite redeemed")
	}
	var stored int
	_ = d.Owner.QueryRow(ctx, `SELECT count(*) FROM invites WHERE encode(token_hash,'escape') LIKE '%'||$1||'%'`, inv.Token).Scan(&stored)
	if stored != 0 {
		t.Fatal("raw invite token stored")
	}
}

func TestAdminPasswordResetSignsOutEverywhere(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	s := identity.New(d.App)
	ctx := context.Background()
	admin := setupAdmin(t, s)
	ap, _ := s.Authenticate(ctx, admin.Secret)
	inv, _ := s.CreateInvite(ctx, meta("10.0.0.1"), ap, "user@example.com")
	user, _ := s.RedeemInvite(ctx, meta("10.0.0.2"), inv.Token, "User", pw)
	up, _ := s.Authenticate(ctx, user.Secret)

	if _, _, err := s.CreatePasswordReset(ctx, meta("10.0.0.2"), up, admin.User.ID); !errors.Is(err, identity.ErrForbidden) {
		t.Fatal("non-admin issued a reset for the admin")
	}
	tok, _, err := s.CreatePasswordReset(ctx, meta("10.0.0.1"), ap, user.User.ID)
	if err != nil {
		t.Fatal(err)
	}
	const newPW = "a different long passphrase"
	if err := s.ResetPassword(ctx, meta("10.0.0.2"), tok, newPW); err != nil {
		t.Fatal(err)
	}
	if err := s.ResetPassword(ctx, meta("10.0.0.2"), tok, newPW); !errors.Is(err, identity.ErrInvalidToken) {
		t.Fatal("reset token reused")
	}
	if _, err := s.Authenticate(ctx, user.Secret); !errors.Is(err, identity.ErrUnauthenticated) {
		t.Fatal("old session survived password reset")
	}
	if _, err := s.Login(ctx, meta("10.0.0.3"), "user@example.com", pw); !errors.Is(err, identity.ErrInvalidLogin) {
		t.Fatal("old password still works")
	}
	if _, err := s.Login(ctx, meta("10.0.0.3"), "user@example.com", newPW); err != nil {
		t.Fatalf("new password: %v", err)
	}
}

// A01-7, ADR 0134: the host CLI resets the sole administrator's lost password. It signs the
// account out at once, audits without an actor, and the token works once at /reset.
func TestHostPasswordReset(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	s := identity.New(d.App)
	ctx := context.Background()
	admin := setupAdmin(t, s)
	if _, _, err := s.HostPasswordReset(ctx, identity.Meta{}, "nobody@example.com"); !errors.Is(err, identity.ErrNotFound) {
		t.Fatalf("unknown email: %v", err)
	}
	tok, exp, err := s.HostPasswordReset(ctx, identity.Meta{}, " Admin@Example.com ")
	if err != nil || time.Until(exp) < 23*time.Hour {
		t.Fatalf("reset: %v %v", err, exp)
	}
	if _, err := s.Authenticate(ctx, admin.Secret); !errors.Is(err, identity.ErrUnauthenticated) {
		t.Fatal("the session survived a host reset")
	}
	var audited int
	_ = d.Owner.QueryRow(ctx, `SELECT count(*) FROM audit_events WHERE action = 'password.reset_issued' AND actor_user_id IS NULL
	  AND target_id = $1 AND details->>'via' = 'host_cli'`, admin.User.ID.String()).Scan(&audited)
	if audited != 1 {
		t.Fatalf("audit rows: %d", audited)
	}
	const newPW = "a different long passphrase"
	if err := s.ResetPassword(ctx, meta("10.0.0.2"), tok, newPW); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Login(ctx, meta("10.0.0.3"), "admin@example.com", newPW); err != nil {
		t.Fatalf("new password: %v", err)
	}
	if err := s.ResetPassword(ctx, meta("10.0.0.2"), tok, newPW); !errors.Is(err, identity.ErrInvalidToken) {
		t.Fatal("reset token reused")
	}
}

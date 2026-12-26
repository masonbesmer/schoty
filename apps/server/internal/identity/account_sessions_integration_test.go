//go:build integration

package identity_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"schoty/internal/db/dbtest"
	"schoty/internal/identity"
)

// ADR 0120 (A02-9): a session records how its second step was completed; sessions still waiting for it
// are not listed.
func TestSessionListNamesSecondStepAndHidesPending(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := context.Background()
	offset := time.Duration(0)
	clock := func() time.Time { return time.Now().Add(offset) }
	s := identity.New(d.App, identity.WithMasterKey(make([]byte, 32)), identity.WithClock(clock))
	admin := setupAdmin(t, s)
	p, _ := s.Authenticate(ctx, admin.Secret)
	enr, err := s.BeginTOTP(ctx, meta("10.0.0.1"), p, "Schoty")
	if err != nil {
		t.Fatal(err)
	}
	recovery, err := s.ConfirmTOTP(ctx, meta("10.0.0.1"), p, code(t, enr.Secret, clock()))
	if err != nil {
		t.Fatal(err)
	}
	methods := func(as identity.Principal) map[string]string {
		rows, err := s.Sessions(ctx, as.UserID)
		if err != nil {
			t.Fatal(err)
		}
		out := map[string]string{}
		for _, r := range rows {
			out[r.ID.String()] = r.AuthMethod
		}
		return out
	}
	if got := methods(p); len(got) != 1 || got[p.SessionID.String()] != "setup" {
		t.Fatalf("the setup session: %v", got)
	}

	// A password sign-in that stops at the code is not a session.
	pendingLogin, _ := s.Login(ctx, meta("10.0.0.2"), "admin@example.com", pw)
	pending, _ := s.Authenticate(ctx, pendingLogin.Secret)
	if !pending.MFAPending || len(methods(p)) != 1 {
		t.Fatalf("pending session listed: %v", methods(p))
	}

	offset += 30 * time.Second
	withCode, err := s.VerifySecondFactor(ctx, meta("10.0.0.2"), pending, code(t, enr.Secret, clock()), "")
	if err != nil {
		t.Fatal(err)
	}
	codeSession, _ := s.Authenticate(ctx, withCode.Secret)
	rl, _ := s.Login(ctx, meta("10.0.0.3"), "admin@example.com", pw)
	rp, _ := s.Authenticate(ctx, rl.Secret)
	withRecovery, err := s.VerifySecondFactor(ctx, meta("10.0.0.3"), rp, "", recovery[0])
	if err != nil {
		t.Fatal(err)
	}
	recoverySession, _ := s.Authenticate(ctx, withRecovery.Secret)
	got := methods(p)
	if len(got) != 3 || got[codeSession.SessionID.String()] != "totp" || got[recoverySession.SessionID.String()] != "recovery_code" {
		t.Fatalf("methods: %v", got)
	}
	// A session that never completes still expires on its own short lifetime.
	stale, _ := s.Login(ctx, meta("10.0.0.4"), "admin@example.com", pw)
	if _, err := d.Owner.Exec(ctx, `UPDATE sessions SET idle_expires_at = now() - interval '1 second' WHERE mfa_pending`); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Authenticate(ctx, stale.Secret); !errors.Is(err, identity.ErrUnauthenticated) {
		t.Fatalf("expired pending session: %v", err)
	}

	// Signing out the other sessions ends the pending ones too, but counts only the two it listed (A02-14, ADR 0127).
	waiting, _ := s.Login(ctx, meta("10.0.0.5"), "admin@example.com", pw)
	n, err := s.RevokeOtherSessions(ctx, meta("10.0.0.1"), p)
	if err != nil || n != 2 {
		t.Fatalf("revoked %d listed sessions, %v; want 2", n, err)
	}
	if _, err := s.Authenticate(ctx, waiting.Secret); !errors.Is(err, identity.ErrUnauthenticated) {
		t.Fatalf("a pending sign-in outlived revoke-others: %v", err)
	}
	var audited int64
	if err := d.Owner.QueryRow(ctx, `SELECT (details->>'count')::bigint FROM audit_events WHERE action = 'auth.other_sessions_revoked'
		AND details->>'reason' IS NULL`).Scan(&audited); err != nil || audited != 4 {
		t.Fatalf("audited count %d, %v; want every ended session (4)", audited, err)
	}
}

// ADR 0120 (A02-11): turning on the first second factor ends the person's other sessions; the acting one stays.
func TestSecondFactorChangesEndOtherSessions(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := context.Background()
	s := identity.New(d.App, identity.WithMasterKey(make([]byte, 32)))
	admin := setupAdmin(t, s)
	ap, _ := s.Authenticate(ctx, admin.Secret)

	other, err := s.Login(ctx, meta("10.0.0.2"), "admin@example.com", pw)
	if err != nil {
		t.Fatal(err)
	}
	enr, err := s.BeginTOTP(ctx, meta("10.0.0.1"), ap, "Schoty")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.ConfirmTOTP(ctx, meta("10.0.0.1"), ap, code(t, enr.Secret, time.Now())); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Authenticate(ctx, other.Secret); !errors.Is(err, identity.ErrUnauthenticated) {
		t.Fatalf("another session survived turning on two-step verification: %v", err)
	}
	if _, err := s.Authenticate(ctx, admin.Secret); err != nil {
		t.Fatalf("the acting session ended: %v", err)
	}
	var audited int
	if err := d.Owner.QueryRow(ctx, `SELECT count(*) FROM audit_events WHERE action = 'auth.other_sessions_revoked'
		AND details->>'reason' = 'second_factor_enabled' AND (details->>'count')::int = 1`).Scan(&audited); err != nil || audited != 1 {
		t.Fatalf("audit rows: %d %v", audited, err)
	}

	// An administrator's reset ends the person's sessions; resetting one's own keeps the acting session.
	inv, err := s.CreateInvite(ctx, meta("10.0.0.1"), ap, "member@example.com")
	if err != nil {
		t.Fatal(err)
	}
	member, err := s.RedeemInvite(ctx, meta("10.0.0.9"), inv.Token, "Member", pw)
	if err != nil {
		t.Fatal(err)
	}
	mp, _ := s.Authenticate(ctx, member.Secret)
	second, err := s.Login(ctx, meta("10.0.0.8"), "member@example.com", pw)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.AdminResetTwoFactor(ctx, meta("10.0.0.1"), ap, mp.UserID); err != nil {
		t.Fatal(err)
	}
	for _, secret := range []string{member.Secret, second.Secret} {
		if _, err := s.Authenticate(ctx, secret); !errors.Is(err, identity.ErrUnauthenticated) {
			t.Fatalf("a session survived the administrator's reset: %v", err)
		}
	}
	if _, err := s.Authenticate(ctx, admin.Secret); err != nil {
		t.Fatalf("the administrator's own session ended: %v", err)
	}
}

// A03-16: one open instance invitation per address, whatever its case; one whose address has an account is not listed.
func TestInstanceInviteIsUniquePerAddress(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := context.Background()
	s := identity.New(d.App)
	admin := setupAdmin(t, s)
	ap, _ := s.Authenticate(ctx, admin.Secret)

	first, err := s.CreateInvite(ctx, meta("10.0.0.1"), ap, "ivan@example.test")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreateInvite(ctx, meta("10.0.0.1"), ap, "IVAN@Example.test"); !errors.Is(err, identity.ErrInviteExists) {
		t.Fatalf("second open invitation: %v", err)
	}
	// Once revoked, the address can be invited again.
	if err := s.RevokeInvite(ctx, meta("10.0.0.1"), ap, first.Invite.ID); err != nil {
		t.Fatal(err)
	}
	second, err := s.CreateInvite(ctx, meta("10.0.0.1"), ap, "ivan@example.test")
	if err != nil {
		t.Fatalf("invite after revoking: %v", err)
	}
	// An account made another way leaves the invitation unlistable.
	if _, err := d.Owner.Exec(ctx, `INSERT INTO users (email, email_normalized, display_name, webauthn_handle)
		VALUES ('Ivan@Example.test', 'ivan@example.test', 'Ivan', decode(repeat('77', 32), 'hex'))`); err != nil {
		t.Fatal(err)
	}
	open, err := s.Invites(ctx, ap, nil, 100)
	if err != nil {
		t.Fatal(err)
	}
	for _, inv := range open {
		if inv.ID == second.Invite.ID {
			t.Fatal("an invitation whose address has an account is listed as open")
		}
	}
}

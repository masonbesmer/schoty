//go:build integration

package identity_test

import (
	"context"
	"crypto/hmac"
	"crypto/sha1"
	"encoding/base32"
	"encoding/binary"
	"errors"
	"fmt"
	"testing"
	"time"

	"schoty/internal/db/dbtest"
	"schoty/internal/identity"
)

func code(t *testing.T, secretB32 string, at time.Time) string {
	t.Helper()
	secret, err := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(secretB32)
	if err != nil {
		t.Fatal(err)
	}
	var msg [8]byte
	binary.BigEndian.PutUint64(msg[:], uint64(at.Unix()/30))
	m := hmac.New(sha1.New, secret)
	m.Write(msg[:])
	sum := m.Sum(nil)
	off := sum[len(sum)-1] & 0x0f
	return fmt.Sprintf("%06d", (binary.BigEndian.Uint32(sum[off:off+4])&0x7fffffff)%1_000_000)
}

func TestTOTPLifecycle(t *testing.T) {
	t.Parallel()
	d := dbtest.New(t)
	ctx := context.Background()
	offset := time.Duration(0)
	clock := func() time.Time { return time.Now().Add(offset) }
	s := identity.New(d.App, identity.WithMasterKey(make([]byte, 32)), identity.WithClock(clock))

	if _, err := identity.New(d.App).BeginTOTP(ctx, meta("10.0.0.1"), identity.Principal{RecentAuth: time.Now()}, "Schoty"); err == nil {
		t.Fatal("TOTP without master key must fail closed")
	}
	admin := setupAdmin(t, s)
	p, _ := s.Authenticate(ctx, admin.Secret)
	enr, err := s.BeginTOTP(ctx, meta("10.0.0.1"), p, "Schoty")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.ConfirmTOTP(ctx, meta("10.0.0.1"), p, "000000"); !errors.Is(err, identity.ErrInvalidCode) {
		t.Fatalf("wrong confirm code: %v", err)
	}
	recovery, err := s.ConfirmTOTP(ctx, meta("10.0.0.1"), p, code(t, enr.Secret, clock()))
	if err != nil || len(recovery) != 10 {
		t.Fatalf("confirm: %v %d", err, len(recovery))
	}
	if _, err := s.BeginTOTP(ctx, meta("10.0.0.1"), p, "Schoty"); !errors.Is(err, identity.ErrTOTPState) {
		t.Fatal("re-enrolling over an active factor must be refused")
	}
	var plain int
	_ = d.Owner.QueryRow(ctx, `SELECT count(*) FROM totp_factors WHERE position(convert_to($1,'UTF8') in secret_enc) > 0`, enr.Secret).Scan(&plain)
	if plain != 0 {
		t.Fatal("TOTP secret stored in plaintext")
	}

	// Login now requires a second factor; the pending session grants nothing else.
	res, err := s.Login(ctx, meta("10.0.0.2"), "admin@example.com", pw)
	if err != nil || !res.MFARequired {
		t.Fatalf("login: %v %+v", err, res.MFARequired)
	}
	pend, _ := s.Authenticate(ctx, res.Secret)
	if !pend.MFAPending {
		t.Fatal("session should be MFA-pending")
	}
	// Code used during confirmation is replayed: refused.
	if _, err := s.VerifySecondFactor(ctx, meta("10.0.0.2"), pend, code(t, enr.Secret, clock()), ""); !errors.Is(err, identity.ErrInvalidCode) {
		t.Fatalf("replayed code: %v", err)
	}
	offset += 30 * time.Second
	done, err := s.VerifySecondFactor(ctx, meta("10.0.0.2"), pend, code(t, enr.Secret, clock()), "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.Authenticate(ctx, res.Secret); !errors.Is(err, identity.ErrUnauthenticated) {
		t.Fatal("pre-MFA secret must stop working after elevation (fixation)")
	}
	if full, err := s.Authenticate(ctx, done.Secret); err != nil || full.MFAPending {
		t.Fatalf("elevated session: %v", err)
	}

	// Recovery codes work once.
	r2, _ := s.Login(ctx, meta("10.0.0.3"), "admin@example.com", pw)
	p2, _ := s.Authenticate(ctx, r2.Secret)
	if _, err := s.VerifySecondFactor(ctx, meta("10.0.0.3"), p2, "", recovery[0]); err != nil {
		t.Fatalf("recovery code: %v", err)
	}
	r3, _ := s.Login(ctx, meta("10.0.0.4"), "admin@example.com", pw)
	p3, _ := s.Authenticate(ctx, r3.Secret)
	if _, err := s.VerifySecondFactor(ctx, meta("10.0.0.4"), p3, "", recovery[0]); !errors.Is(err, identity.ErrInvalidCode) {
		t.Fatal("recovery code reused")
	}
	// Brute force of the second factor is rate-limited.
	var limited bool
	for range 8 {
		if _, err := s.VerifySecondFactor(ctx, meta("10.0.0.4"), p3, "123456", ""); errors.Is(err, identity.ErrRateLimited) {
			limited = true
			break
		}
	}
	if !limited {
		t.Fatal("second-factor attempts not rate-limited")
	}

	// Disabling needs a recent sign-in.
	_, _ = d.Owner.Exec(ctx, `UPDATE sessions SET recent_auth_at = now() - interval '11 minutes'`)
	fp, _ := s.Authenticate(ctx, done.Secret)
	if err := s.DisableTOTP(ctx, meta("10.0.0.2"), fp); !errors.Is(err, identity.ErrRecentAuthRequired) {
		t.Fatalf("stale session disabled TOTP: %v", err)
	}
	if err := s.Reauthenticate(ctx, meta("10.0.0.2"), fp, "wrong password here"); !errors.Is(err, identity.ErrInvalidLogin) {
		t.Fatal("reauth with wrong password")
	}
	if err := s.Reauthenticate(ctx, meta("10.0.0.2"), fp, pw); err != nil {
		t.Fatal(err)
	}
	fp, _ = s.Authenticate(ctx, done.Secret)
	if err := s.DisableTOTP(ctx, meta("10.0.0.2"), fp); err != nil {
		t.Fatal(err)
	}
	if r4, err := s.Login(ctx, meta("10.0.0.5"), "admin@example.com", pw); err != nil || r4.MFARequired {
		t.Fatal("login should not need MFA after disabling")
	}
}

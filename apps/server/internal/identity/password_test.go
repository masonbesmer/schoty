package identity

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"
)

// ID-2: at most cap(argonSlots) hashes run at once; others wait and give up with their request.
func TestArgonConcurrencyIsBounded(t *testing.T) {
	var releases []func()
	for range cap(argonSlots) {
		release, err := acquireArgon(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		releases = append(releases, release)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 50*time.Millisecond)
	defer cancel()
	if _, err := hashPassword(ctx, "a password of enough length"); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("hash beyond the bound: %v", err)
	}
	if _, _, err := verifyPassword(ctx, dummyHash, "a password of enough length"); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("verify beyond the bound: %v", err)
	}
	releases[0]()
	if _, err := hashPassword(t.Context(), "a password of enough length"); err != nil {
		t.Fatalf("hash after a slot frees: %v", err)
	}
	for _, release := range releases[1:] {
		release()
	}
	if cap(argonSlots) < 1 || cap(argonSlots) > 4 {
		t.Fatalf("bound %d", cap(argonSlots))
	}
}

// ADR 0120 (A01-10): length is the policy, but a password of whitespace only is refused.
func TestValidatePasswordRefusesWhitespaceOnly(t *testing.T) {
	for _, pw := range []string{"            ", "\t\t\t\t\t\t\t\t\t\t\t\t", " \u00a0\u2003 \u3000 \t\n  \u00a0 \u2003 ", strings.Repeat(" ", 256)} {
		if err := ValidatePassword(pw); !errors.Is(err, ErrBlankPassword) || !errors.Is(err, ErrWeakPassword) {
			t.Errorf("%q: %v", pw, err)
		}
	}
	for _, pw := range []string{"a password with spaces", "            x", "short", "", strings.Repeat("x", 257)} {
		err := ValidatePassword(pw)
		if pw == "a password with spaces" || pw == "            x" {
			if err != nil {
				t.Errorf("%q refused: %v", pw, err)
			}
		} else if !errors.Is(err, ErrWeakPassword) || errors.Is(err, ErrBlankPassword) {
			t.Errorf("%q: %v", pw, err)
		}
	}
}

// ADR 0127 (A01-13, A02-16): a password of invisible characters only is as blank as one of spaces;
// a visible character anywhere makes it a password.
func TestValidatePasswordRefusesInvisibleOnly(t *testing.T) {
	for _, r := range []string{"\u200b", "\ufeff", "\u180e", "\u3164", "\u2800", "\u115f", "\uffa0", "\u2060", "\ufe0f", "\u200d", "\u00ad"} {
		pw := strings.Repeat(r, 12)
		if err := ValidatePassword(pw); !errors.Is(err, ErrBlankPassword) {
			t.Errorf("%U x 12: %v", []rune(r)[0], err)
		}
		if err := ValidatePassword(strings.Repeat(r, 11) + "x"); err != nil {
			t.Errorf("%U x 11 + x refused: %v", []rune(r)[0], err)
		}
	}
	if err := ValidatePassword(" \u200b\t\ufeff \u3164\u2800      "); !errors.Is(err, ErrBlankPassword) {
		t.Errorf("mixed blank: %v", err)
	}
	for _, pw := range []string{"пароль-пароль", "😀😀😀😀😀😀😀😀😀😀😀😀", "a\u0301a\u0301a\u0301a\u0301a\u0301a\u0301"} {
		if err := ValidatePassword(pw); err != nil {
			t.Errorf("%q refused: %v", pw, err)
		}
	}
}

// ADR 0127 (A01-14): the maximum is 256 characters, not bytes, at every length check, and sign-in
// verifies such a password.
func TestPasswordMaximumCountsCharacters(t *testing.T) {
	for _, tc := range []struct {
		pw string
		ok bool
	}{
		{strings.Repeat("щ", 256), true}, {strings.Repeat("щ", 257), false},
		{strings.Repeat("😀", 256), true}, {strings.Repeat("😀", 257), false},
		{strings.Repeat("x", 256), true}, {strings.Repeat("x", 257), false},
	} {
		if err := ValidatePassword(tc.pw); (err == nil) != tc.ok {
			t.Errorf("%d characters, %d bytes: %v", len([]rune(tc.pw)), len(tc.pw), err)
		}
	}
	pw := strings.Repeat("😀", 256)
	hash, err := HashPassword(pw)
	if err != nil {
		t.Fatal(err)
	}
	if ok, _ := VerifyPassword(hash, pw); !ok {
		t.Fatal("a 256-character, 1024-byte password does not verify")
	}
	if ok, _ := VerifyPassword(hash, pw+"x"); ok {
		t.Fatal("a 257-character password verified")
	}
}

// ADR 0172: a display name is one line of visible text; one from before the rule may stay.
func TestPersonName(t *testing.T) {
	for _, name := range []string{"Ava Chen", "  Ava  ", "שירה כהן", "Zoë", strings.Repeat("é", 200)} {
		if got, err := personName(name, ""); err != nil || got != strings.TrimSpace(name) {
			t.Errorf("%q: %q, %v", name, got, err)
		}
	}
	for _, name := range []string{"", " ", "A\nB", "​", "Ava ‮nehC", strings.Repeat("é", 201)} {
		if _, err := personName(name, ""); !errors.Is(err, ErrInvalidName) {
			t.Errorf("%q: %v", name, err)
		}
	}
	if got, err := personName("Ava ‮nehC", "Ava ‮nehC"); err != nil || got != "Ava ‮nehC" {
		t.Errorf("unchanged: %q, %v", got, err)
	}
}

// P21-007: a new address must be one mail can reach; signing in with an older one still works.
func TestNewEmailLimits(t *testing.T) {
	long := strings.Repeat("b", 65) + "@example.test"
	for address, ok := range map[string]bool{strings.Repeat("b", 64) + "@example.test": true, long: false, "a@" + strings.Repeat("d", 60) + ".test": true,
		"a@" + strings.Repeat(strings.Repeat("d", 50)+".", 6) + "test": false} {
		if _, _, err := newEmail(address); (err == nil) != ok {
			t.Errorf("%s: %v", address, err)
		}
	}
	if _, normalized, err := NormalizeEmail(long); err != nil || normalized != long {
		t.Errorf("sign-in address: %q, %v", normalized, err)
	}
}

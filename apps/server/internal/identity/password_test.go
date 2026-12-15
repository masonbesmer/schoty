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

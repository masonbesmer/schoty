package identity

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"runtime"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/crypto/argon2"
)

// Argon2id parameters: OWASP 2023 baseline (m=19 MiB, t=2, p=1), chosen so a
// Raspberry Pi-class host stays responsive. Encoded per hash, so they can be raised later
// and old hashes still verify (and get rehashed on next login).
var argon = struct {
	memory  uint32
	time    uint32
	threads uint8
	keyLen  uint32
}{19 * 1024, 2, 1, 32}

const (
	MinPasswordLen = 12
	MaxPasswordLen = 256 // bounds hashing cost of hostile input
)

var ErrWeakPassword = errors.New("identity: password must be 12–256 characters")

// ErrBlankPassword is a password of enough length that holds nothing visible: only white space or
// invisible characters (ADRs 0120, 0127). It is an ErrWeakPassword, so callers that only care whether
// the password was refused keep working.
var ErrBlankPassword = fmt.Errorf("%w: a password cannot be only spaces or invisible characters", ErrWeakPassword)

// ValidatePassword applies the password policy: 12 to 256 characters (Unicode code points, ADR 0127),
// not blank.
func ValidatePassword(pw string) error {
	if !passwordLength(pw) || utf8.RuneCountInString(pw) < MinPasswordLen {
		return ErrWeakPassword
	}
	if Blank(pw) {
		return ErrBlankPassword
	}
	return nil
}

// passwordLength reports whether pw is at most MaxPasswordLen characters. The byte bound first
// keeps hostile input cheap to refuse: no character is longer than 4 bytes in UTF-8.
func passwordLength(pw string) bool {
	return len(pw) <= 4*MaxPasswordLen && utf8.RuneCountInString(pw) <= MaxPasswordLen
}

// Blank reports whether s shows nothing: every character is Unicode white space, a control or
// format character (zero-width space U+200B, BOM U+FEFF, Mongolian vowel separator U+180E),
// another default-ignorable one (Hangul fillers U+115F, U+1160, U+3164, U+FFA0, variation
// selectors) or the blank Braille pattern U+2800 (ADR 0127). The empty string is blank.
func Blank(s string) bool {
	for _, r := range s {
		if !unicode.IsSpace(r) && !unicode.In(r, unicode.Cc, unicode.Cf, unicode.Other_Default_Ignorable_Code_Point, unicode.Variation_Selector) && r != '\u2800' {
			return false
		}
	}
	return true
}

func HashPassword(pw string) (string, error) {
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return "", err
	}
	key := argon2.IDKey([]byte(pw), salt, argon.time, argon.memory, argon.threads, argon.keyLen)
	b64 := base64.RawStdEncoding
	return fmt.Sprintf("$argon2id$v=%d$m=%d,t=%d,p=%d$%s$%s", argon2.Version, argon.memory, argon.time, argon.threads, b64.EncodeToString(salt), b64.EncodeToString(key)), nil
}

// VerifyPassword reports whether pw matches and whether the hash should be upgraded.
func VerifyPassword(encoded, pw string) (ok, rehash bool) {
	parts := strings.Split(encoded, "$")
	if len(parts) != 6 || parts[1] != "argon2id" || !passwordLength(pw) {
		return false, false
	}
	var v int
	var m, t uint32
	var p uint8
	if _, err := fmt.Sscanf(parts[2], "v=%d", &v); err != nil || v != argon2.Version {
		return false, false
	}
	if _, err := fmt.Sscanf(parts[3], "m=%d,t=%d,p=%d", &m, &t, &p); err != nil || m > 1<<20 || t > 10 || p == 0 || p > 16 {
		return false, false
	}
	b64 := base64.RawStdEncoding
	salt, err1 := b64.DecodeString(parts[4])
	want, err2 := b64.DecodeString(parts[5])
	if err1 != nil || err2 != nil || len(want) == 0 || len(want) > 64 {
		return false, false
	}
	got := argon2.IDKey([]byte(pw), salt, t, m, p, uint32(len(want)))
	ok = subtle.ConstantTimeCompare(got, want) == 1
	return ok, ok && (m < argon.memory || t < argon.time)
}

// argonSlots bounds concurrent Argon2id operations (19 MiB each) across the process: bursts
// of sign-in, setup, invitation and reset requests wait for a slot, or give up when their
// request ends, instead of exhausting memory (finding ID-2).
var argonSlots = make(chan struct{}, min(4, runtime.GOMAXPROCS(0)))

func acquireArgon(ctx context.Context) (release func(), err error) {
	select {
	case argonSlots <- struct{}{}:
		return func() { <-argonSlots }, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// hashPassword is HashPassword within the concurrency bound.
func hashPassword(ctx context.Context, pw string) (string, error) {
	release, err := acquireArgon(ctx)
	if err != nil {
		return "", err
	}
	defer release()
	return HashPassword(pw)
}

// verifyPassword is VerifyPassword within the concurrency bound.
func verifyPassword(ctx context.Context, encoded, pw string) (ok, rehash bool, err error) {
	release, err := acquireArgon(ctx)
	if err != nil {
		return false, false, err
	}
	defer release()
	ok, rehash = VerifyPassword(encoded, pw)
	return ok, rehash, nil
}

// dummyHash equalizes timing for unknown accounts.
var dummyHash, _ = HashPassword("timing-equalizer-not-a-real-password")

package identity

import (
	"schoty/internal/emailaddr"
	"schoty/internal/plaintext"
	"schoty/internal/ratelimit"

	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"strings"
	"time"
	"unicode/utf8"
)

var ErrInvalidEmail = errors.New("identity: invalid email address")

// NormalizeEmail is the single normalization used for uniqueness and lookup:
// NFC, trimmed, lowercased. No provider-specific rewriting (dots, plus tags).
func NormalizeEmail(s string) (display, normalized string, err error) {
	if display, normalized, err = emailaddr.Normalize(s); err != nil {
		return "", "", ErrInvalidEmail
	}
	return display, normalized, nil
}

// newEmail is NormalizeEmail for an address that is about to be used for the first time: mail to it
// must be possible, so its local part is at most 64 bytes and its domain at most 255 (RFC 5321).
// Signing in with an older, longer address keeps working.
func newEmail(s string) (display, normalized string, err error) {
	if display, normalized, err = NormalizeEmail(s); err != nil {
		return "", "", err
	}
	if at := strings.LastIndex(normalized, "@"); at > 64 || len(normalized)-at-1 > 255 {
		return "", "", ErrInvalidEmail
	}
	return display, normalized, nil
}

// personName checks a display name against the rule for names (ADR 0172); current is the name it
// replaces, which may stay as it is.
func personName(name, current string) (string, error) {
	name = strings.TrimSpace(name)
	if name == "" || utf8.RuneCountInString(name) > 200 || name != current && plaintext.Problem(name) != "" {
		return "", ErrInvalidName
	}
	return name, nil
}

// NewSecret returns a 256-bit random token (base64url) and its SHA-256 hash for storage.
func NewSecret() (token string, hash []byte) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	token = base64.RawURLEncoding.EncodeToString(b)
	return token, HashSecret(token)
}

func HashSecret(token string) []byte {
	h := sha256.Sum256([]byte(token))
	return h[:]
}

// Limiter is the shared fixed-window limiter (internal/ratelimit).
type Limiter = ratelimit.Limiter

func NewLimiter(max int, per time.Duration) *Limiter { return ratelimit.New(max, per) }

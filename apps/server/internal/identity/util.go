package identity

import (
	"schoty/internal/ratelimit"

	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"net/mail"
	"strings"
	"time"

	"golang.org/x/text/unicode/norm"
)

var ErrInvalidEmail = errors.New("identity: invalid email address")

// NormalizeEmail is the single normalization used for uniqueness and lookup:
// NFC, trimmed, lowercased. No provider-specific rewriting (dots, plus tags).
func NormalizeEmail(s string) (display, normalized string, err error) {
	s = norm.NFC.String(strings.TrimSpace(s))
	a, err := mail.ParseAddress(s)
	if err != nil || a.Address != s || len(s) > 320 || !strings.Contains(s, "@") {
		return "", "", ErrInvalidEmail
	}
	return s, strings.ToLower(s), nil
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

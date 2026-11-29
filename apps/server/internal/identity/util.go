package identity

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"net/mail"
	"strings"
	"sync"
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

// Limiter is a fixed-window counter per key (login per IP and per account). In-process:
// Atlas runs as one app instance per database; a multi-replica deployment needs a shared store.
type Limiter struct {
	mu     sync.Mutex
	max    int
	window time.Duration
	hits   map[string]*window
	now    func() time.Time
}

type window struct {
	start time.Time
	n     int
}

func NewLimiter(max int, per time.Duration) *Limiter {
	return &Limiter{max: max, window: per, hits: map[string]*window{}, now: time.Now}
}

// Blocked reports whether key has used up its window without recording an attempt.
func (l *Limiter) Blocked(key string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	w := l.hits[key]
	return w != nil && l.now().Sub(w.start) < l.window && w.n >= l.max
}

// Allow records an attempt and reports whether it is within the limit.
func (l *Limiter) Allow(key string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	if len(l.hits) > 50_000 { // bound memory under spraying; drop expired windows
		for k, w := range l.hits {
			if now.Sub(w.start) >= l.window {
				delete(l.hits, k)
			}
		}
	}
	w := l.hits[key]
	if w == nil || now.Sub(w.start) >= l.window {
		w = &window{start: now}
		l.hits[key] = w
	}
	w.n++
	return w.n <= l.max
}

// Package nativeauth implements the authorization-code + PKCE (S256) exchange used by the
// native app after the user signs in through ASWebAuthenticationSession, plus rotating
// refresh tokens with reuse detection. Secrets are stored only as SHA-256 hashes.
package nativeauth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"regexp"
	"time"

	"github.com/google/uuid"
)

var (
	ErrInvalidRequest = errors.New("nativeauth: invalid request")
	ErrInvalidGrant   = errors.New("nativeauth: invalid grant") // unknown, expired, replayed, or mismatched code
	ErrTokenReuse     = errors.New("nativeauth: refresh token reuse; family revoked")
	ErrNotFound       = errors.New("nativeauth: not found")
)

// Client is a registered native client with exact-match redirect URIs.
type Client struct {
	ID           string
	RedirectURIs []string
}

// CodeGrant is what an authorization code is bound to.
type CodeGrant struct {
	ClientID    string
	RedirectURI string
	Challenge   string // base64url(SHA-256(verifier)), S256 only
	UserID      uuid.UUID
	ExpiresAt   time.Time
}

// Store persists hashed codes and refresh tokens. TakeCode must atomically delete and
// return (single use under concurrency). RotateRefresh must atomically mark old as used
// and insert new expiring at min(now+idle, family deadline); it returns ErrNotFound for
// unknown, expired, revoked or past-deadline tokens, and if old was already used it must
// revoke the whole family and return ErrTokenReuse. The family deadline is fixed when the
// family is created and never extended (absolute session limit).
type Store interface {
	PutCode(ctx context.Context, hash [32]byte, g CodeGrant) error
	TakeCode(ctx context.Context, hash [32]byte) (CodeGrant, error)
	PutRefresh(ctx context.Context, hash [32]byte, family uuid.UUID, userID uuid.UUID, expires, familyDeadline time.Time) error
	RotateRefresh(ctx context.Context, old, new [32]byte, idle time.Duration, now time.Time) (userID uuid.UUID, err error)
}

type Service struct {
	Store       Store
	Clients     map[string]Client
	Now         func() time.Time
	CodeTTL     time.Duration // default 60s
	IdleTTL     time.Duration // refresh token lifetime without use; default 7 days (docs/03)
	AbsoluteTTL time.Duration // session family hard limit; default 30 days (docs/03)
}

var verifierRE = regexp.MustCompile(`^[A-Za-z0-9._~-]{43,128}$`)
var challengeRE = regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`)

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

func (s *Service) clientAllows(clientID, redirect string) bool {
	c, ok := s.Clients[clientID]
	if !ok {
		return false
	}
	for _, r := range c.RedirectURIs {
		if subtle.ConstantTimeCompare([]byte(r), []byte(redirect)) == 1 {
			return true
		}
	}
	return false
}

// IssueCode is called after the user authenticated in the browser session.
func (s *Service) IssueCode(ctx context.Context, user uuid.UUID, clientID, redirectURI, challenge, method string) (string, error) {
	if method != "S256" || !challengeRE.MatchString(challenge) || !s.clientAllows(clientID, redirectURI) || user == uuid.Nil {
		return "", ErrInvalidRequest
	}
	code := randomToken()
	ttl := s.CodeTTL
	if ttl == 0 {
		ttl = 60 * time.Second
	}
	err := s.Store.PutCode(ctx, sha256.Sum256([]byte(code)), CodeGrant{
		ClientID: clientID, RedirectURI: redirectURI, Challenge: challenge, UserID: user, ExpiresAt: s.now().Add(ttl),
	})
	return code, err
}

// Tokens returned to the native client. The access token is a separate short-lived
// credential minted by the session layer (P1-2); here we return the user and refresh token.
type Tokens struct {
	UserID       uuid.UUID
	RefreshToken string
}

// Exchange redeems a code exactly once. Any mismatch consumes the code anyway.
func (s *Service) Exchange(ctx context.Context, code, verifier, clientID, redirectURI string) (Tokens, error) {
	if code == "" || !verifierRE.MatchString(verifier) {
		return Tokens{}, ErrInvalidRequest
	}
	g, err := s.Store.TakeCode(ctx, sha256.Sum256([]byte(code)))
	if errors.Is(err, ErrNotFound) {
		return Tokens{}, ErrInvalidGrant
	}
	if err != nil {
		return Tokens{}, err
	}
	sum := sha256.Sum256([]byte(verifier))
	computed := base64.RawURLEncoding.EncodeToString(sum[:])
	if !s.now().Before(g.ExpiresAt) ||
		subtle.ConstantTimeCompare([]byte(computed), []byte(g.Challenge)) != 1 ||
		g.ClientID != clientID || g.RedirectURI != redirectURI {
		return Tokens{}, ErrInvalidGrant
	}
	refresh := randomToken()
	now := s.now()
	deadline := now.Add(s.absoluteTTL())
	expires := Earliest(now.Add(s.idleTTL()), deadline)
	if err := s.Store.PutRefresh(ctx, sha256.Sum256([]byte(refresh)), uuid.New(), g.UserID, expires, deadline); err != nil {
		return Tokens{}, err
	}
	return Tokens{UserID: g.UserID, RefreshToken: refresh}, nil
}

// Refresh rotates a refresh token. Presenting an already-rotated token revokes its family.
func (s *Service) Refresh(ctx context.Context, token string) (Tokens, error) {
	if token == "" {
		return Tokens{}, ErrInvalidRequest
	}
	next := randomToken()
	user, err := s.Store.RotateRefresh(ctx, sha256.Sum256([]byte(token)), sha256.Sum256([]byte(next)), s.idleTTL(), s.now())
	if errors.Is(err, ErrNotFound) {
		return Tokens{}, ErrInvalidGrant
	}
	if err != nil {
		return Tokens{}, err
	}
	return Tokens{UserID: user, RefreshToken: next}, nil
}

func (s *Service) idleTTL() time.Duration {
	if s.IdleTTL == 0 {
		return 7 * 24 * time.Hour
	}
	return s.IdleTTL
}

func (s *Service) absoluteTTL() time.Duration {
	if s.AbsoluteTTL == 0 {
		return 30 * 24 * time.Hour
	}
	return s.AbsoluteTTL
}

func randomToken() string {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		panic(err) // crypto/rand failure is unrecoverable
	}
	return base64.RawURLEncoding.EncodeToString(b)
}

// Earliest returns the earlier of two instants (stores use it to cap rotated expiry).
func Earliest(a, b time.Time) time.Time {
	if a.Before(b) {
		return a
	}
	return b
}

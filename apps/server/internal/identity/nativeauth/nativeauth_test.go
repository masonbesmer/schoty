package nativeauth

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
)

// memStore is a test double with the same atomicity guarantees required of the SQL store.
type memStore struct {
	mu       sync.Mutex
	codes    map[[32]byte]CodeGrant
	refresh  map[[32]byte]*rt
	families map[uuid.UUID]bool // revoked
}

type rt struct {
	family, user uuid.UUID
	used         bool
	expires      time.Time
}

func newStore() *memStore {
	return &memStore{codes: map[[32]byte]CodeGrant{}, refresh: map[[32]byte]*rt{}, families: map[uuid.UUID]bool{}}
}

func (m *memStore) PutCode(_ context.Context, h [32]byte, g CodeGrant) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.codes[h] = g
	return nil
}

func (m *memStore) TakeCode(_ context.Context, h [32]byte) (CodeGrant, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	g, ok := m.codes[h]
	if !ok {
		return CodeGrant{}, ErrNotFound
	}
	delete(m.codes, h)
	return g, nil
}

func (m *memStore) PutRefresh(_ context.Context, h [32]byte, fam, user uuid.UUID, exp time.Time) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.refresh[h] = &rt{family: fam, user: user, expires: exp}
	return nil
}

func (m *memStore) RotateRefresh(_ context.Context, old, next [32]byte, exp, now time.Time) (uuid.UUID, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	t, ok := m.refresh[old]
	if !ok || m.families[t.family] || !now.Before(t.expires) {
		return uuid.Nil, ErrNotFound
	}
	if t.used {
		m.families[t.family] = true
		return uuid.Nil, ErrTokenReuse
	}
	t.used = true
	m.refresh[next] = &rt{family: t.family, user: t.user, expires: exp}
	return t.user, nil
}

const redirect = "atlas://auth/callback"

func challengeFor(v string) string {
	s := sha256.Sum256([]byte(v))
	return base64.RawURLEncoding.EncodeToString(s[:])
}

var verifier = strings.Repeat("v", 50)

func newService(now *time.Time) *Service {
	return &Service{Store: newStore(), Clients: map[string]Client{"atlas-ios": {ID: "atlas-ios", RedirectURIs: []string{redirect}}}, Now: func() time.Time { return *now }}
}

func TestHappyPathAndReplay(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	s := newService(&now)
	ctx := context.Background()
	user := uuid.New()
	code, err := s.IssueCode(ctx, user, "atlas-ios", redirect, challengeFor(verifier), "S256")
	if err != nil {
		t.Fatal(err)
	}
	tok, err := s.Exchange(ctx, code, verifier, "atlas-ios", redirect)
	if err != nil || tok.UserID != user || tok.RefreshToken == "" {
		t.Fatalf("exchange: %v %+v", err, tok)
	}
	if _, err := s.Exchange(ctx, code, verifier, "atlas-ios", redirect); !errors.Is(err, ErrInvalidGrant) {
		t.Fatalf("replayed code accepted: %v", err)
	}
}

func TestIssueRejects(t *testing.T) {
	now := time.Now()
	s := newService(&now)
	ctx := context.Background()
	u := uuid.New()
	for name, f := range map[string]func() error{
		"plain method": func() error {
			_, e := s.IssueCode(ctx, u, "atlas-ios", redirect, challengeFor(verifier), "plain")
			return e
		},
		"unknown client": func() error { _, e := s.IssueCode(ctx, u, "evil", redirect, challengeFor(verifier), "S256"); return e },
		"redirect prefix": func() error {
			_, e := s.IssueCode(ctx, u, "atlas-ios", redirect+"/x", challengeFor(verifier), "S256")
			return e
		},
		"open redirect": func() error {
			_, e := s.IssueCode(ctx, u, "atlas-ios", "https://evil.test/cb", challengeFor(verifier), "S256")
			return e
		},
		"malformed challenge": func() error { _, e := s.IssueCode(ctx, u, "atlas-ios", redirect, "short", "S256"); return e },
	} {
		if !errors.Is(f(), ErrInvalidRequest) {
			t.Errorf("%s accepted", name)
		}
	}
}

func TestExchangeMismatchesConsumeCode(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	ctx := context.Background()
	cases := map[string]func(s *Service, code string) error{
		"wrong verifier": func(s *Service, c string) error {
			_, e := s.Exchange(ctx, c, strings.Repeat("w", 50), "atlas-ios", redirect)
			return e
		},
		"wrong redirect": func(s *Service, c string) error {
			_, e := s.Exchange(ctx, c, verifier, "atlas-ios", "atlas://other")
			return e
		},
		"wrong client": func(s *Service, c string) error {
			_, e := s.Exchange(ctx, c, verifier, "atlas-web", redirect)
			return e
		},
		"expired": func(s *Service, c string) error {
			now = now.Add(61 * time.Second)
			_, e := s.Exchange(ctx, c, verifier, "atlas-ios", redirect)
			return e
		},
	}
	for name, attempt := range cases {
		s := newService(&now)
		code, _ := s.IssueCode(ctx, uuid.New(), "atlas-ios", redirect, challengeFor(verifier), "S256")
		if err := attempt(s, code); !errors.Is(err, ErrInvalidGrant) {
			t.Errorf("%s: %v", name, err)
		}
		if _, err := s.Exchange(ctx, code, verifier, "atlas-ios", redirect); !errors.Is(err, ErrInvalidGrant) {
			t.Errorf("%s: code still usable after failed attempt", name)
		}
	}
}

func TestConcurrentCodeRedemptionSingleWinner(t *testing.T) {
	now := time.Now()
	s := newService(&now)
	ctx := context.Background()
	code, _ := s.IssueCode(ctx, uuid.New(), "atlas-ios", redirect, challengeFor(verifier), "S256")
	var wins atomic.Int32
	var wg sync.WaitGroup
	for range 32 {
		wg.Go(func() {
			if _, err := s.Exchange(ctx, code, verifier, "atlas-ios", redirect); err == nil {
				wins.Add(1)
			}
		})
	}
	wg.Wait()
	if wins.Load() != 1 {
		t.Fatalf("%d winners", wins.Load())
	}
}

func TestRefreshRotationAndReuseRevokesFamily(t *testing.T) {
	now := time.Now()
	s := newService(&now)
	ctx := context.Background()
	code, _ := s.IssueCode(ctx, uuid.New(), "atlas-ios", redirect, challengeFor(verifier), "S256")
	t0, _ := s.Exchange(ctx, code, verifier, "atlas-ios", redirect)
	t1, err := s.Refresh(ctx, t0.RefreshToken)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.Refresh(ctx, t0.RefreshToken); !errors.Is(err, ErrTokenReuse) {
		t.Fatalf("reuse not detected: %v", err)
	}
	if _, err := s.Refresh(ctx, t1.RefreshToken); !errors.Is(err, ErrInvalidGrant) {
		t.Fatalf("family not revoked: %v", err)
	}
}

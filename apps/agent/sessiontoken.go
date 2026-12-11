package main

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"
)

// Session identity tokens (ADR 0079): the token a self-hosted session's hooks and wrapper
// inherit as CLAUDE_CODE_SESSION_ACCESS_TOKEN, "sk-ant-cc-" and an ES256 JWS signed by
// Anthropic. Checked against the published keys, it proves which session is calling.

const defaultJWKSURL = "https://api.anthropic.com/v1/code/.well-known/jwks.json"

var errSessionToken = errors.New("invalid session token")

type tokenVerifier struct {
	jwksURL string
	http    *http.Client
	pool    string // the environment, ccpool_…: must be an audience
	org     string // the dispatching login's organization UUID
	now     func() time.Time

	mu      sync.Mutex
	keys    map[string]*ecdsa.PublicKey
	fetched time.Time // last successful fetch
	tried   time.Time // last fetch attempt
}

// key returns the signing key by kid. Keys are refreshed after 5 minutes, and for an
// unknown kid, with at most one fetch attempt every 30 seconds and none holding the lock;
// when a fetch fails the keys already known stay in use.
func (v *tokenVerifier) key(kid string) (*ecdsa.PublicKey, error) {
	v.mu.Lock()
	now := v.now()
	k := v.keys[kid]
	fetch := (k == nil || now.Sub(v.fetched) >= 5*time.Minute) && now.Sub(v.tried) >= 30*time.Second
	if fetch {
		v.tried = now
	}
	v.mu.Unlock()
	if fetch {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		keys, err := v.fetch(ctx)
		cancel()
		v.mu.Lock()
		if err == nil {
			v.keys, v.fetched = keys, now
		}
		k = v.keys[kid]
		v.mu.Unlock()
		if err != nil && k == nil {
			return nil, fmt.Errorf("session token keys: %w", err)
		}
	}
	if k == nil {
		return nil, errSessionToken
	}
	return k, nil
}

func (v *tokenVerifier) fetch(ctx context.Context) (map[string]*ecdsa.PublicKey, error) {
	req, err := http.NewRequestWithContext(ctx, "GET", v.jwksURL, nil)
	if err != nil {
		return nil, err
	}
	res, err := v.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return nil, fmt.Errorf("HTTP %d", res.StatusCode)
	}
	var set struct {
		Keys []struct{ Kty, Crv, Kid, X, Y string }
	}
	if err := json.NewDecoder(http.MaxBytesReader(nil, res.Body, 64<<10)).Decode(&set); err != nil {
		return nil, err
	}
	keys := map[string]*ecdsa.PublicKey{}
	for _, k := range set.Keys {
		x, ex := base64.RawURLEncoding.DecodeString(k.X)
		y, ey := base64.RawURLEncoding.DecodeString(k.Y)
		if k.Kty != "EC" || k.Crv != "P-256" || k.Kid == "" || ex != nil || ey != nil || len(x) != 32 || len(y) != 32 {
			continue
		}
		pub := &ecdsa.PublicKey{Curve: elliptic.P256(), X: new(big.Int).SetBytes(x), Y: new(big.Int).SetBytes(y)}
		if pub.Curve.IsOnCurve(pub.X, pub.Y) {
			keys[k.Kid] = pub
		}
	}
	return keys, nil
}

// verify checks the token and returns its session, cse_…: signature, issuer ccr, the
// environment as audience, the session_worker role, the organization and expiry.
func (v *tokenVerifier) verify(token string) (string, error) {
	raw, ok := strings.CutPrefix(token, "sk-ant-cc-")
	parts := strings.Split(raw, ".")
	if !ok || len(parts) != 3 {
		return "", errSessionToken
	}
	var header struct{ Alg, Kid string }
	if b, err := base64.RawURLEncoding.DecodeString(parts[0]); err != nil || json.Unmarshal(b, &header) != nil || header.Alg != "ES256" {
		return "", errSessionToken
	}
	sig, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil || len(sig) != 64 {
		return "", errSessionToken
	}
	k, err := v.key(header.Kid)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
	if !ecdsa.Verify(k, sum[:], new(big.Int).SetBytes(sig[:32]), new(big.Int).SetBytes(sig[32:])) {
		return "", errSessionToken
	}
	var c struct {
		Iss     string          `json:"iss"`
		Aud     json.RawMessage `json:"aud"`
		Exp     int64           `json:"exp"`
		Role    string          `json:"ccr:role"`
		Session string          `json:"ccr:session_id"`
		Org     string          `json:"organization_uuid"`
	}
	b, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil || json.Unmarshal(b, &c) != nil {
		return "", errSessionToken
	}
	var aud []string
	if json.Unmarshal(c.Aud, &aud) != nil {
		var one string
		_ = json.Unmarshal(c.Aud, &one)
		aud = []string{one}
	}
	if c.Iss != "ccr" || !slices.Contains(aud, v.pool) || c.Role != "session_worker" || c.Org != v.org ||
		!strings.HasPrefix(c.Session, "cse_") || v.now().Unix() >= c.Exp {
		return "", errSessionToken
	}
	return c.Session, nil
}

// sessionKey is the part of a session id shared by its session_… and cse_… forms.
func sessionKey(id string) string {
	for _, p := range []string{"session_", "cse_"} {
		if k, ok := strings.CutPrefix(id, p); ok {
			return k
		}
	}
	return ""
}

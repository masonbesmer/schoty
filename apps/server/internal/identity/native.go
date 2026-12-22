package identity

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"regexp"
	"strings"
	"time"

	"schoty/internal/db"
	"schoty/internal/db/sqlcdb"
	"schoty/internal/tenancy"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

var (
	ErrInvalidClient = errors.New("identity: unknown client or redirect URI")
	ErrInvalidGrant  = errors.New("identity: invalid, expired or replayed grant")
)

const (
	AuthCodeTTL    = 60 * time.Second
	AccessTokenTTL = 15 * time.Minute
)

// NativeClient is a registered public client (PKCE required, no secret).
type NativeClient struct {
	ID           string
	RedirectURIs []string
}

// NativeClients lists the clients allowed to use the code flow. The official iOS app
// uses a private-use scheme; universal links can be added once a domain exists.
var NativeClients = map[string]NativeClient{
	"schoty-ios": {ID: "schoty-ios", RedirectURIs: []string{"schoty://auth/callback"}},
}

var (
	challengeRE = regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`)
	verifierRE  = regexp.MustCompile(`^[A-Za-z0-9._~-]{43,128}$`)
)

// ValidateAuthorizeRequest checks client, exact redirect URI and PKCE parameters before
// anything is shown or redirected (never redirect to an unregistered URI).
func ValidateAuthorizeRequest(clientID, redirectURI, challenge, method string) error {
	c, ok := NativeClients[clientID]
	if !ok {
		return ErrInvalidClient
	}
	allowed := false
	for _, r := range c.RedirectURIs {
		if subtle.ConstantTimeCompare([]byte(r), []byte(redirectURI)) == 1 {
			allowed = true
		}
	}
	if !allowed {
		return ErrInvalidClient
	}
	if method != "S256" || !challengeRE.MatchString(challenge) {
		return ErrInvalidGrant
	}
	return nil
}

// IssueAuthCode binds a one-time code to a fully signed-in browser session's user.
func (s *Service) IssueAuthCode(ctx context.Context, m Meta, p Principal, clientID, redirectURI, challenge, method string) (string, error) {
	if p.MFAPending {
		return "", ErrUnauthenticated
	}
	if err := ValidateAuthorizeRequest(clientID, redirectURI, challenge, method); err != nil {
		return "", err
	}
	// The app signs in through an ephemeral browser session, so a real request always
	// follows a fresh sign-in. An older session means the request did not start in the
	// app (another app could hold the custom-scheme callback): ask for the password.
	if err := s.RequireRecentAuth(p); err != nil {
		return "", err
	}
	code, hash := NewSecret()
	return code, s.tx(ctx, func(q *sqlcdb.Queries) error {
		if err := q.InsertAuthCode(ctx, sqlcdb.InsertAuthCodeParams{CodeHash: hash, UserID: p.UserID, ClientID: clientID, RedirectUri: redirectURI,
			CodeChallenge: challenge, AuthMethod: p.AuthMethod, ExpiresAt: s.now().Add(AuthCodeTTL), RecentAuthAt: p.RecentAuth, SecondFactor: p.SecondFactor}); err != nil {
			return err
		}
		return s.audit(ctx, q, m, &p.UserID, "native.code_issued", "client", clientID, nil)
	})
}

type NativeTokens struct {
	AccessToken  string
	RefreshToken string
	ExpiresIn    time.Duration
	User         sqlcdb.User
}

// ExchangeCode redeems a code exactly once (any mismatch also consumes it) and opens a
// native session: one refresh-token family per device.
func (s *Service) ExchangeCode(ctx context.Context, m Meta, code, verifier, clientID, redirectURI, deviceName string) (NativeTokens, error) {
	if code == "" || len(code) > 100 || !verifierRE.MatchString(verifier) {
		return NativeTokens{}, ErrInvalidGrant
	}
	// Consume first, in its own committed statement: a failed attempt must burn the code
	// (a rollback would restore it). DELETE ... RETURNING is atomic under concurrency.
	g, err := s.q.TakeAuthCode(ctx, HashSecret(code))
	if errors.Is(err, pgx.ErrNoRows) {
		_ = s.audit(ctx, s.q, m, nil, "native.code_rejected", "", "", nil)
		return NativeTokens{}, ErrInvalidGrant
	} else if err != nil {
		return NativeTokens{}, err
	}
	sum := sha256.Sum256([]byte(verifier))
	if !s.now().Before(g.ExpiresAt) || g.ClientID != clientID || g.RedirectUri != redirectURI ||
		subtle.ConstantTimeCompare([]byte(base64.RawURLEncoding.EncodeToString(sum[:])), []byte(g.CodeChallenge)) != 1 {
		_ = s.audit(ctx, s.q, m, &g.UserID, "native.code_rejected", "", "", nil)
		return NativeTokens{}, ErrInvalidGrant
	}
	var out NativeTokens
	err = s.tx(ctx, func(q *sqlcdb.Queries) error {
		u, err := q.GetUser(ctx, g.UserID)
		if err != nil || u.Status != "active" {
			return ErrInvalidGrant
		}
		now := s.now()
		sess, err := q.InsertSession(ctx, sqlcdb.InsertSessionParams{UserID: u.ID, Kind: "native", AuthMethod: g.AuthMethod, SecondFactor: g.SecondFactor,
			ClientLabel: truncate(deviceName, 200), IdleExpiresAt: now.Add(SessionIdle), AbsoluteExpiresAt: now.Add(SessionAbsolute)})
		if err != nil {
			return err
		}
		// Inherit the browser session's recent-auth: a stale browser session must not mint
		// a native session that passes step-up checks (security review fix). The second factor
		// is inherited the same way (ADR 0066).
		if err := q.SetSessionRecentAuth(ctx, sqlcdb.SetSessionRecentAuthParams{ID: sess.ID, RecentAuthAt: g.RecentAuthAt}); err != nil {
			return err
		}
		if out, err = s.mintNative(ctx, q, sess.ID, sess.AbsoluteExpiresAt); err != nil {
			return err
		}
		out.User = u
		return s.audit(ctx, q, m, &u.ID, "native.session_created", "session", sess.ID.String(), map[string]any{"client": clientID})
	})
	return out, err
}

func (s *Service) mintNative(ctx context.Context, q *sqlcdb.Queries, session uuid.UUID, absolute time.Time) (NativeTokens, error) {
	access, ah := NewSecret()
	refresh, rh := NewSecret()
	now := s.now()
	if err := q.InsertAccessToken(ctx, sqlcdb.InsertAccessTokenParams{TokenHash: ah, SessionID: session, ExpiresAt: earliest(now.Add(AccessTokenTTL), absolute)}); err != nil {
		return NativeTokens{}, err
	}
	if err := q.InsertRefreshToken(ctx, sqlcdb.InsertRefreshTokenParams{TokenHash: rh, SessionID: session, ExpiresAt: earliest(now.Add(SessionIdle), absolute)}); err != nil {
		return NativeTokens{}, err
	}
	return NativeTokens{AccessToken: access, RefreshToken: refresh, ExpiresIn: AccessTokenTTL}, nil
}

// RefreshNative rotates a refresh token. Presenting an already-used token revokes the
// whole device session (token theft detection); the absolute limit is never extended.
func (s *Service) RefreshNative(ctx context.Context, m Meta, token string) (NativeTokens, error) {
	if token == "" || len(token) > 100 {
		return NativeTokens{}, ErrInvalidGrant
	}
	var out NativeTokens
	var reuse bool
	var owner uuid.UUID
	err := s.tx(ctx, func(q *sqlcdb.Queries) error {
		r, err := q.GetRefreshForUpdate(ctx, HashSecret(token))
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrInvalidGrant
		} else if err != nil {
			return err
		}
		now := s.now()
		if r.RevokedAt != nil || r.UserStatus != "active" || !now.Before(r.ExpiresAt) || !now.Before(r.AbsoluteExpiresAt) {
			return ErrInvalidGrant
		}
		if r.UsedAt != nil {
			reuse, owner = true, r.UserID
			if err := q.RevokeSessionByID(ctx, r.SessionID); err != nil {
				return err
			}
			return s.audit(ctx, q, m, &r.UserID, "native.refresh_reuse_revoked", "session", r.SessionID.String(), nil)
		}
		if err := q.MarkRefreshUsed(ctx, HashSecret(token)); err != nil {
			return err
		}
		if err := q.ExtendNativeSession(ctx, sqlcdb.ExtendNativeSessionParams{ID: r.SessionID, IdleExpiresAt: now.Add(SessionIdle)}); err != nil {
			return err
		}
		if out, err = s.mintNative(ctx, q, r.SessionID, r.AbsoluteExpiresAt); err != nil {
			return err
		}
		out.User, err = q.GetUser(ctx, r.UserID)
		return err
	})
	if reuse && err == nil {
		_ = s.sessionsEnded(owner, nil)
		return NativeTokens{}, ErrInvalidGrant // revocation committed; caller must sign in again
	}
	return out, err
}

func earliest(a, b time.Time) time.Time {
	if a.Before(b) {
		return a
	}
	return b
}

// AuthenticateBearer resolves a native access token.
func (s *Service) AuthenticateBearer(ctx context.Context, token string) (Principal, error) {
	if token == "" || len(token) > 100 {
		return Principal{}, ErrUnauthenticated
	}
	row, err := s.q.GetActiveAccessToken(ctx, HashSecret(token))
	if errors.Is(err, pgx.ErrNoRows) {
		return Principal{}, ErrUnauthenticated
	} else if err != nil {
		return Principal{}, err
	}
	return Principal{UserID: row.UserID, SessionID: row.SessionID, RecentAuth: row.RecentAuthAt, SecondFactor: row.SecondFactor, AccessExpiresAt: &row.AccessExpiresAt}, nil
}

// AuthenticateAPIToken resolves an API token (schoty_pat_…) of an active user. The
// principal carries the token's workspace and scopes; last use is recorded at most
// once a minute.
func (s *Service) AuthenticateAPIToken(ctx context.Context, token string) (Principal, error) {
	if !strings.HasPrefix(token, tenancy.TokenPrefix) || len(token) > 100 {
		return Principal{}, ErrUnauthenticated
	}
	var p Principal
	var lastUsed *time.Time
	var runID, runProject *uuid.UUID
	err := s.pool.QueryRow(ctx, `SELECT id, workspace_id, user_id, scopes, last_used_at, run_id, run_project, run_tools, plan_hash FROM api_token_principal($1)`, HashSecret(token)).
		Scan(&p.TokenID, &p.TokenWorkspace, &p.UserID, &p.Scopes, &lastUsed, &runID, &runProject, &p.RunTools, &p.PlanHash)
	if errors.Is(err, pgx.ErrNoRows) {
		return Principal{}, ErrUnauthenticated
	} else if err != nil {
		return Principal{}, err
	}
	if runID != nil {
		p.RunID, p.RunProject = *runID, *runProject
	}
	if now := s.now(); lastUsed == nil || now.Sub(*lastUsed) > touchGranularity {
		_ = db.InWorkspaceTx(ctx, s.pool, p.TokenWorkspace, func(tx pgx.Tx) error {
			_, err := tx.Exec(ctx, `UPDATE api_tokens SET last_used_at = $3 WHERE workspace_id = $1 AND id = $2`, p.TokenWorkspace, p.TokenID, now)
			return err
		})
	}
	return p, nil
}

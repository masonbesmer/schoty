// Package identity owns accounts, credentials, sessions and the security audit trail.
package identity

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"net/netip"
	"time"

	"schoty/internal/db/sqlcdb"
	"schoty/internal/tenancy"

	"github.com/go-webauthn/webauthn/webauthn"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

var (
	ErrSetupDone       = errors.New("identity: setup already completed")
	ErrBadSetupToken   = errors.New("identity: invalid or expired setup token")
	ErrInvalidLogin    = errors.New("identity: invalid email or password") // never says which
	ErrRateLimited     = errors.New("identity: too many attempts")
	ErrUnauthenticated = errors.New("identity: not signed in")
	ErrEmailTaken      = errors.New("identity: email already registered")
	ErrInviteExists    = errors.New("identity: an open invitation already exists for this email")
	ErrInvalidName     = errors.New("identity: display name must be 1–200 characters on one line")
	ErrNotFound        = errors.New("identity: not found")
)

const (
	SessionIdle      = 7 * 24 * time.Hour  // docs/03
	SessionAbsolute  = 30 * 24 * time.Hour // docs/03
	MFAPendingTTL    = 10 * time.Minute
	SetupTokenTTL    = time.Hour
	touchGranularity = time.Minute
)

// Meta describes the request for rate limiting and audit.
type Meta struct {
	IP        netip.Addr
	RequestID string
	UserAgent string
}

type Service struct {
	pool          *pgxpool.Pool
	tenant        *tenancy.Service
	noStarter     bool // setup creates no workspace (the server default; the library default seeds, for tests)
	q             *sqlcdb.Queries
	now           func() time.Time
	masterKey     []byte
	webauthn      *webauthn.WebAuthn
	oidc          *oidcState
	loginIP       *Limiter // all attempts per client IP
	loginPair     *Limiter // failures per account+IP
	loginAcct     *Limiter // failures per account across all IPs (distributed guessing cap)
	loginUser     *Limiter // re-authentication attempts per signed-in user
	mfaLimiter    *Limiter
	mfaHourly     *Limiter // long-window cap: 5/min alone allows ~7,200 guesses a day
	inviteLimiter *Limiter
	credentialIP  *Limiter // setup, invitation and password-reset attempts per client IP (ID-2)
	reauthHourly  *Limiter // failed re-authentications per user over an hour (ID-5)
	ended         func(user uuid.UUID)
}

type Option func(*Service)

// WithMasterKey enables features that encrypt secrets at rest (TOTP).
func WithMasterKey(k []byte) Option { return func(s *Service) { s.masterKey = k } }

// WithStarter chooses whether first-time setup creates the Workspace workspace and its Starter project.
func WithStarter(on bool) Option { return func(s *Service) { s.noStarter = !on } }

// WithClock replaces time.Now (tests).
func WithClock(now func() time.Time) Option { return func(s *Service) { s.now = now } }

func New(pool *pgxpool.Pool, opts ...Option) *Service {
	s := &Service{
		pool: pool, q: sqlcdb.New(pool), now: time.Now, tenant: tenancy.New(pool),
		loginIP:       NewLimiter(20, time.Minute),
		loginPair:     NewLimiter(5, time.Minute),
		loginAcct:     NewLimiter(100, 15*time.Minute),
		loginUser:     NewLimiter(5, time.Minute),
		mfaLimiter:    NewLimiter(5, time.Minute),
		mfaHourly:     NewLimiter(30, time.Hour),
		inviteLimiter: NewLimiter(20, time.Minute),
		credentialIP:  NewLimiter(20, time.Minute),
		reauthHourly:  NewLimiter(30, time.Hour),
	}
	for _, o := range opts {
		o(s)
	}
	return s
}

// Principal is the authenticated caller of a request.
type Principal struct {
	UserID          uuid.UUID
	SessionID       uuid.UUID
	MFAPending      bool
	RecentAuth      time.Time
	AuthMethod      string     // how the session was established (password, passkey, ...)
	SecondFactor    bool       // the session (or native token's session) signed in with a second factor (ADR 0066)
	AccessExpiresAt *time.Time // present for a verified native access token
	// API token principals (ADR 0044): the token, its workspace and scopes. The HTTP
	// layer admits them only to operations their scopes list, inside TokenWorkspace.
	TokenID        uuid.UUID
	TokenWorkspace uuid.UUID
	Scopes         []string
	// Run tokens (ADR 0078): valid only while the run's claim holds, in the run's project,
	// for the Schoty MCP tools the approved plan grants; PlanHash is that plan's payload hash.
	RunID      uuid.UUID
	RunProject uuid.UUID
	RunTools   []string
	PlanHash   []byte
}

// TwoFactorSession reports whether the workspace two-factor policy counts this sign-in
// (ADR 0066): a session or native token established with a passkey, or completed with TOTP or
// a recovery code. Personal API tokens keep the enrollment rule: under the policy only such a
// session can create one, since token creation is a workspace route.
func (p Principal) TwoFactorSession() bool { return p.TokenID != uuid.Nil || p.SecondFactor }

// SessionResult is returned to the HTTP layer, which sets the cookie.
type SessionResult struct {
	Secret      string
	ExpiresAt   time.Time
	User        sqlcdb.User
	MFARequired bool
}

func (s *Service) tx(ctx context.Context, fn func(q *sqlcdb.Queries) error) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error { return fn(s.q.WithTx(tx)) })
}

func (s *Service) audit(ctx context.Context, q *sqlcdb.Queries, m Meta, actor *uuid.UUID, action string, targetType, targetID string, details map[string]any) error {
	b, _ := json.Marshal(details)
	if details == nil {
		b = []byte("{}")
	}
	p := sqlcdb.InsertAuditParams{ActorUserID: actor, Action: action, Details: b}
	if targetType != "" {
		p.TargetType, p.TargetID = &targetType, &targetID
	}
	if m.IP.IsValid() {
		p.ClientIp = &m.IP
	}
	if m.RequestID != "" {
		p.RequestID = &m.RequestID
	}
	return q.InsertAudit(ctx, p)
}

// --- bootstrap ---

// InstanceID is the stable identity of this database installation.
func (s *Service) InstanceID(ctx context.Context) (uuid.UUID, error) {
	return s.q.GetInstanceIdentity(ctx)
}

// SetupRequired reports whether the instance still needs its first administrator.
func (s *Service) SetupRequired(ctx context.Context) (bool, error) {
	var done bool
	err := s.pool.QueryRow(ctx, `SELECT setup_completed_at IS NOT NULL FROM instance_settings`).Scan(&done)
	return !done, err
}

// CreateSetupToken is called by the operator CLI (`schoty admin setup-token`). It is never
// exposed over HTTP; possession of database access is the bootstrap trust anchor.
func (s *Service) CreateSetupToken(ctx context.Context) (string, error) {
	required, err := s.SetupRequired(ctx)
	if err != nil {
		return "", err
	}
	if !required {
		return "", ErrSetupDone
	}
	token, hash := NewSecret()
	return token, s.q.InsertSetupToken(ctx, sqlcdb.InsertSetupTokenParams{TokenHash: hash, ExpiresAt: s.now().Add(SetupTokenTTL)})
}

// Setup creates the first instance administrator (and, with WithStarter, a starter workspace) exactly once. The instance_settings row
// lock serializes concurrent attempts; the token is single-use.
func (s *Service) Setup(ctx context.Context, m Meta, token, email, name, password string) (SessionResult, error) {
	if !s.credentialIP.Allow("ip:" + m.IP.String()) {
		return SessionResult{}, ErrRateLimited
	}
	display, normalized, err := newEmail(email)
	if err != nil {
		return SessionResult{}, err
	}
	if name, err = personName(name, ""); err != nil {
		return SessionResult{}, err
	}
	if err := ValidatePassword(password); err != nil {
		return SessionResult{}, err
	}
	// The state and token are checked before the password is hashed (ID-2), and again,
	// authoritatively, under the lock below.
	var done, valid bool
	err = s.pool.QueryRow(ctx, `SELECT setup_completed_at IS NOT NULL, EXISTS (SELECT 1 FROM setup_tokens WHERE token_hash = $1 AND expires_at > now())
		FROM instance_settings`, HashSecret(token)).Scan(&done, &valid)
	switch {
	case err != nil:
		return SessionResult{}, err
	case done:
		return SessionResult{}, ErrSetupDone
	case !valid:
		_ = s.audit(ctx, s.q, m, nil, "instance.setup_failed", "", "", nil)
		return SessionResult{}, ErrBadSetupToken
	}
	hash, err := hashPassword(ctx, password)
	if err != nil {
		return SessionResult{}, err
	}
	var res SessionResult
	err = pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		q := s.q.WithTx(tx)
		done, err := q.InstanceSetupCompleted(ctx) // FOR UPDATE
		if err != nil {
			return err
		}
		if done {
			return ErrSetupDone
		}
		if _, err := q.ConsumeSetupToken(ctx, HashSecret(token)); errors.Is(err, pgx.ErrNoRows) {
			return ErrBadSetupToken
		} else if err != nil {
			return err
		}
		u, err := q.InsertUser(ctx, sqlcdb.InsertUserParams{Email: display, EmailNormalized: normalized, DisplayName: name, IsInstanceAdmin: true, WebauthnHandle: randomHandle()})
		if err != nil {
			return err
		}
		if err := q.UpsertPassword(ctx, sqlcdb.UpsertPasswordParams{UserID: u.ID, Hash: hash}); err != nil {
			return err
		}
		if err := q.MarkSetupCompleted(ctx); err != nil {
			return err
		}
		if err := q.DeleteAllSetupTokens(ctx); err != nil {
			return err
		}
		res, err = s.newBrowserSession(ctx, q, u, "setup", false, m)
		if err != nil {
			return err
		}
		if err := s.audit(ctx, q, m, &u.ID, "instance.setup", "user", u.ID.String(), nil); err != nil {
			return err
		}
		if s.noStarter {
			return nil
		}
		return s.tenant.Bootstrap(ctx, tx, u.ID, tenancy.AuditMeta{IP: m.IP, RequestID: m.RequestID})
	})
	if err != nil {
		if !errors.Is(err, ErrSetupDone) {
			_ = s.audit(ctx, s.q, m, nil, "instance.setup_failed", "", "", nil)
		}
		return SessionResult{}, err
	}
	return res, nil
}

func randomHandle() []byte {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return b
}

func (s *Service) newBrowserSession(ctx context.Context, q *sqlcdb.Queries, u sqlcdb.User, method string, mfaPending bool, m Meta) (SessionResult, error) {
	if u.Kind != "person" {
		return SessionResult{}, ErrInvalidLogin // service identities never sign in
	}
	secret, hash := NewSecret()
	now := s.now()
	abs := now.Add(SessionAbsolute)
	idle := now.Add(SessionIdle)
	if mfaPending {
		abs, idle = now.Add(MFAPendingTTL), now.Add(MFAPendingTTL)
	}
	// A user-verified passkey is the only sign-in that is two factors by itself; the others
	// gain the second factor in VerifySecondFactor (ADR 0066).
	_, err := q.InsertSession(ctx, sqlcdb.InsertSessionParams{
		UserID: u.ID, Kind: "browser", SecretHash: hash, MfaPending: mfaPending, AuthMethod: method,
		ClientLabel: truncate(m.UserAgent, 200), IdleExpiresAt: idle, AbsoluteExpiresAt: abs, SecondFactor: method == "passkey",
	})
	return SessionResult{Secret: secret, ExpiresAt: abs, User: u, MFARequired: mfaPending}, err
}

func truncate(s string, n int) string {
	if r := []rune(s); len(r) > n {
		return string(r[:n])
	}
	return s
}

// --- password login ---

// Login verifies a password. With a confirmed TOTP factor the session starts MFA-pending
// and grants nothing until /auth/totp/verify.
//
// Rate limits (security review fix): failures are counted per account+IP, so an attacker
// cannot lock the real user out from a different address; a looser per-account cap across
// all IPs bounds distributed guessing (a large botnet can still cause a 15-minute lockout;
// accepted and documented in ADR 0008). Each attempt is reserved before the hash and given
// back when it succeeds (ID-4), so parallel guesses cannot exceed the limits.
func (s *Service) Login(ctx context.Context, m Meta, email, password string) (SessionResult, error) {
	_, normalized, err := NormalizeEmail(email)
	pairKey, acctKey := "pair:"+normalized+"|"+m.IP.String(), "acct:"+normalized
	giveBack := func() {}
	limited := !s.loginIP.Allow("ip:" + m.IP.String())
	if !limited && err == nil {
		pairOK, pairBack := s.loginPair.Reserve(pairKey)
		acctOK, acctBack := s.loginAcct.Reserve(acctKey)
		giveBack = func() { pairBack(); acctBack() }
		if limited = !pairOK || !acctOK; limited {
			giveBack() // a refused attempt is not a failed guess
		}
	}
	if limited {
		s.auditRefusedLogin(ctx, m, "auth.login_rate_limited", normalized, err)
		return SessionResult{}, ErrRateLimited
	}
	if err != nil {
		_, _, _ = verifyPassword(ctx, dummyHash, password)
		return SessionResult{}, ErrInvalidLogin
	}
	u, uerr := s.q.GetUserByEmail(ctx, normalized)
	hash := dummyHash
	if uerr == nil {
		if h, err := s.q.GetPasswordHash(ctx, u.ID); err == nil {
			hash = h
		}
	} else if !errors.Is(uerr, pgx.ErrNoRows) {
		giveBack()
		return SessionResult{}, uerr
	}
	ok, rehash, err := verifyPassword(ctx, hash, password)
	if err != nil {
		giveBack()
		return SessionResult{}, err
	}
	if uerr != nil || !ok || hash == dummyHash || u.Status != "active" || u.Kind != "person" {
		s.auditRefusedLogin(ctx, m, "auth.login_failed", normalized, nil)
		return SessionResult{}, ErrInvalidLogin
	}
	giveBack()
	mfa, err := s.hasConfirmedTOTP(ctx, u.ID)
	if err != nil {
		return SessionResult{}, err
	}
	// The upgraded hash is made before the transaction, so no Argon2 slot is awaited inside it.
	var upgraded string
	if rehash {
		upgraded, _ = hashPassword(ctx, password) // best effort: the old hash still verifies
	}
	var res SessionResult
	err = s.tx(ctx, func(q *sqlcdb.Queries) error {
		if upgraded != "" {
			_ = q.UpsertPassword(ctx, sqlcdb.UpsertPasswordParams{UserID: u.ID, Hash: upgraded})
		}
		var err error
		if res, err = s.newBrowserSession(ctx, q, u, "password", mfa, m); err != nil {
			return err
		}
		return s.audit(ctx, q, m, &u.ID, "auth.login", "user", u.ID.String(), map[string]any{"mfa_pending": mfa})
	})
	return res, err
}

// auditRefusedLogin records a sign-in nobody proved to be theirs: it has no actor, and the account it was for is the
// target when there is one (QA P21-011). The address itself is not recorded: people type passwords into that field. The
// lookup runs whether or not the account exists, so the time an answer takes says nothing about it.
func (s *Service) auditRefusedLogin(ctx context.Context, m Meta, action, normalized string, invalid error) {
	kind, target, details := "", "", map[string]any{"account": "unknown"}
	if invalid == nil {
		if u, err := s.q.GetUserByEmail(ctx, normalized); err == nil {
			kind, target, details = "user", u.ID.String(), nil
		}
	}
	_ = s.audit(ctx, s.q, m, nil, action, kind, target, details)
}

func (s *Service) hasConfirmedTOTP(ctx context.Context, user uuid.UUID) (bool, error) {
	var ok bool
	err := s.pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM totp_factors WHERE user_id = $1 AND confirmed_at IS NOT NULL)`, user).Scan(&ok)
	return ok, err
}

// --- session use ---

// Authenticate resolves a browser session secret. MFA-pending sessions authenticate but
// carry MFAPending; the HTTP layer only lets them reach the MFA endpoints.
func (s *Service) Authenticate(ctx context.Context, secret string) (Principal, error) {
	if secret == "" || len(secret) > 100 {
		return Principal{}, ErrUnauthenticated
	}
	row, err := s.q.GetActiveSessionBySecret(ctx, HashSecret(secret))
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && row.UserStatus != "active") {
		return Principal{}, ErrUnauthenticated
	}
	if err != nil {
		return Principal{}, err
	}
	if now := s.now(); now.Sub(row.LastSeenAt) > touchGranularity && !row.MfaPending {
		_ = s.q.TouchSession(ctx, sqlcdb.TouchSessionParams{ID: row.ID, IdleExpiresAt: now.Add(SessionIdle)})
	}
	return Principal{UserID: row.UserID, SessionID: row.ID, MFAPending: row.MfaPending, RecentAuth: row.RecentAuthAt, AuthMethod: row.AuthMethod,
		SecondFactor: row.SecondFactor}, nil
}

// OnSessionsEnded sets what runs after a committed change that may have ended a person's sessions, so
// their open event streams are checked at once instead of at the next heartbeat. Call it before serving.
func (s *Service) OnSessionsEnded(fn func(user uuid.UUID)) { s.ended = fn }

// sessionsEnded reports a change that committed (err is nil) and passes err on.
func (s *Service) sessionsEnded(user uuid.UUID, err error) error {
	if err == nil && s.ended != nil {
		s.ended(user)
	}
	return err
}

func (s *Service) Logout(ctx context.Context, m Meta, p Principal) error {
	return s.sessionsEnded(p.UserID, s.tx(ctx, func(q *sqlcdb.Queries) error {
		if _, err := q.RevokeSession(ctx, sqlcdb.RevokeSessionParams{ID: p.SessionID, UserID: p.UserID}); err != nil {
			return err
		}
		return s.audit(ctx, q, m, &p.UserID, "auth.logout", "session", p.SessionID.String(), nil)
	}))
}

func (s *Service) User(ctx context.Context, id uuid.UUID) (sqlcdb.User, error) {
	return s.q.GetUser(ctx, id)
}

func (s *Service) Sessions(ctx context.Context, user uuid.UUID) ([]sqlcdb.ListUserSessionsRow, error) {
	return s.q.ListUserSessions(ctx, user)
}

// RevokeSession ends one of the caller's own sessions (404 for anyone else's).
func (s *Service) RevokeSession(ctx context.Context, m Meta, p Principal, id uuid.UUID) error {
	return s.sessionsEnded(p.UserID, s.tx(ctx, func(q *sqlcdb.Queries) error {
		n, err := q.RevokeSession(ctx, sqlcdb.RevokeSessionParams{ID: id, UserID: p.UserID})
		if err != nil {
			return err
		}
		if n == 0 {
			return ErrNotFound
		}
		return s.audit(ctx, q, m, &p.UserID, "auth.session_revoked", "session", id.String(), nil)
	}))
}

package identity

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"schoty/internal/db/sqlcdb"
	"schoty/internal/plaintext"
	"schoty/internal/tenancy"

	"github.com/coreos/go-oidc/v3/oidc"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"golang.org/x/oauth2"
)

var (
	ErrOIDCDisabled      = errors.New("identity: single sign-on is not configured")
	ErrOIDCNotLinked     = errors.New("identity: this sign-on identity is not linked to an account")
	ErrOIDCAlreadyLinked = errors.New("identity: this sign-on identity is linked to another account")
	ErrOIDCHasLink       = errors.New("identity: this account already has a single sign-on link")
	ErrOIDCFailed        = errors.New("identity: single sign-on failed")
	ErrOIDCNotAllowed    = errors.New("identity: this sign-on identity is not in the group allowed to use Schoty")
)

// OIDCConfig is the administrator-configured provider. HTTPClient is used for discovery,
// JWKS and token calls (TLS verification always on; tests inject a client trusting a test CA).
type OIDCConfig struct {
	Issuer, ClientID, ClientSecret, RedirectURL string
	// UserGroup (optional) is required to sign in or be provisioned; AdminGroup members are
	// instance administrators, synced at each sign-on. Groups come from the GroupsClaim claim.
	UserGroup, AdminGroup, GroupsClaim string
	HTTPClient                         *http.Client
}

type oidcState struct {
	cfg      OIDCConfig
	mu       sync.Mutex
	provider *oidc.Provider
}

func WithOIDC(c OIDCConfig) Option {
	return func(s *Service) {
		if c.Issuer == "" {
			return
		}
		if c.HTTPClient == nil {
			c.HTTPClient = &http.Client{Timeout: 10 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
		}
		s.oidc = &oidcState{cfg: c}
	}
}

// OIDCEnabled reports whether single sign-on is configured.
func (s *Service) OIDCEnabled() bool { return s.oidc != nil }

func (o *oidcState) ctx(ctx context.Context) context.Context {
	return oidc.ClientContext(ctx, o.cfg.HTTPClient)
}

// get discovers the provider lazily (an unreachable IdP must not stop Schoty from starting).
func (o *oidcState) get(ctx context.Context) (*oidc.Provider, *oauth2.Config, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.provider == nil {
		p, err := oidc.NewProvider(o.ctx(ctx), o.cfg.Issuer)
		if err != nil {
			return nil, nil, err
		}
		o.provider = p
	}
	return o.provider, &oauth2.Config{ClientID: o.cfg.ClientID, ClientSecret: o.cfg.ClientSecret, Endpoint: o.provider.Endpoint(),
		RedirectURL: o.cfg.RedirectURL, Scopes: []string{oidc.ScopeOpenID, "profile", "email"}}, nil
}

type oidcCeremony struct {
	Mode     string `json:"mode"` // login | link
	Nonce    string `json:"nonce"`
	Verifier string `json:"verifier"`
	Next     string `json:"next"`
	Binding  []byte `json:"binding"` // SHA-256 of the browser-binding cookie value
}

// SafeNext keeps post-login redirects on this site: a parsed, relative, rooted path with
// no scheme, host, backslash, whitespace or control characters (security review fix).
func SafeNext(next string) string {
	if next == "" || len(next) > 2048 || !strings.HasPrefix(next, "/") || strings.ContainsRune(next, '\\') {
		return "/"
	}
	for _, r := range next {
		if r <= 0x20 || r == 0x7f {
			return "/"
		}
	}
	u, err := url.Parse(next)
	if err != nil || u.Scheme != "" || u.Host != "" || u.User != nil || !strings.HasPrefix(u.Path, "/") || strings.HasPrefix(u.Path, "//") || strings.HasPrefix(next, "//") {
		return "/"
	}
	return next
}

// OIDCStart returns the provider authorization URL and a browser-binding secret the
// caller must set as a short-lived cookie; the callback only succeeds in the same browser
// (prevents login CSRF and identity-link CSRF). Linking requires a signed-in user with a
// recent sign-in. Login mode also links by verified email or provisions an account (ADR 0081).
func (s *Service) OIDCStart(ctx context.Context, p *Principal, mode, next string) (authURL, binding string, err error) {
	if s.oidc == nil {
		return "", "", ErrOIDCDisabled
	}
	var user *uuid.UUID
	switch mode {
	case "login":
	case "link":
		if p == nil {
			return "", "", ErrUnauthenticated
		}
		if err := s.RequireRecentAuth(*p); err != nil {
			return "", "", err
		}
		user = &p.UserID
	default:
		return "", "", ErrOIDCFailed
	}
	_, conf, err := s.oidc.get(ctx)
	if err != nil {
		return "", "", ErrOIDCFailed
	}
	nonce, _ := NewSecret()
	state, hash := NewSecret()
	binding, bindingHash := NewSecret()
	c := oidcCeremony{Mode: mode, Nonce: nonce, Verifier: oauth2.GenerateVerifier(), Next: SafeNext(next), Binding: bindingHash}
	b, _ := json.Marshal(c)
	_ = s.q.DeleteExpiredCeremonies(ctx)
	if err := s.q.InsertCeremony(ctx, sqlcdb.InsertCeremonyParams{IDHash: hash, Kind: "oidc", UserID: user, Data: b, ExpiresAt: s.now().Add(ceremonyTTL)}); err != nil {
		return "", "", err
	}
	return conf.AuthCodeURL(state, oauth2.S256ChallengeOption(c.Verifier), oidc.Nonce(nonce)), binding, nil
}

// OIDCBindingTTL bounds the browser-binding cookie (matches the ceremony lifetime).
const OIDCBindingTTL = ceremonyTTL

type OIDCResult struct {
	Mode    string
	Session *SessionResult // login only
	Next    string
}

// OIDCCallback validates state (single use), exchanges the code with PKCE, verifies the ID
// token (issuer, audience, expiry, signature, nonce) and signs in or links by (issuer, sub).
//
// binding is the browser-binding cookie value; caller is the signed-in principal of the
// callback request, if any (required for link mode and must match the initiator).
func (s *Service) OIDCCallback(ctx context.Context, m Meta, code, state, binding string, caller *Principal) (OIDCResult, error) {
	if s.oidc == nil {
		return OIDCResult{}, ErrOIDCDisabled
	}
	if code == "" || len(code) > 2048 || len(state) > 100 {
		return OIDCResult{}, ErrOIDCFailed
	}
	row, err := s.q.TakeCeremony(ctx, sqlcdb.TakeCeremonyParams{IDHash: HashSecret(state), Kind: "oidc"}) // committed: single use
	if errors.Is(err, pgx.ErrNoRows) {
		return OIDCResult{}, ErrCeremonyExpired
	} else if err != nil {
		return OIDCResult{}, err
	}
	var c oidcCeremony
	if err := json.Unmarshal(row.Data, &c); err != nil {
		return OIDCResult{}, err
	}
	if len(binding) > 100 || subtle.ConstantTimeCompare(HashSecret(binding), c.Binding) != 1 {
		_ = s.audit(ctx, s.q, m, nil, "auth.oidc_unbound_callback", "", "", nil)
		return OIDCResult{}, ErrOIDCFailed // callback not from the browser that started the flow
	}
	if c.Mode == "link" && (caller == nil || caller.MFAPending || row.UserID == nil || caller.UserID != *row.UserID) {
		return OIDCResult{}, ErrOIDCFailed
	}
	provider, conf, err := s.oidc.get(ctx)
	if err != nil {
		return OIDCResult{}, ErrOIDCFailed
	}
	tok, err := conf.Exchange(s.oidc.ctx(ctx), code, oauth2.VerifierOption(c.Verifier))
	if err != nil {
		return OIDCResult{}, ErrOIDCFailed
	}
	raw, _ := tok.Extra("id_token").(string)
	idt, err := provider.Verifier(&oidc.Config{ClientID: s.oidc.cfg.ClientID, Now: s.now}).Verify(s.oidc.ctx(ctx), raw)
	if err != nil || idt.Nonce != c.Nonce || idt.Subject == "" {
		_ = s.audit(ctx, s.q, m, nil, "auth.oidc_rejected", "", "", nil)
		return OIDCResult{}, ErrOIDCFailed
	}
	issuer := idt.Issuer

	if c.Mode == "link" {
		if row.UserID == nil {
			return OIDCResult{}, ErrOIDCFailed
		}
		if u, err := s.q.GetUser(ctx, *row.UserID); err != nil || u.Kind != "person" {
			return OIDCResult{}, ErrOIDCFailed // service identities cannot link single sign-on
		}
		err := s.tx(ctx, func(q *sqlcdb.Queries) error {
			err := q.InsertOIDCIdentity(ctx, sqlcdb.InsertOIDCIdentityParams{Issuer: issuer, Subject: idt.Subject, UserID: *row.UserID})
			var pe *pgconn.PgError
			if errors.As(err, &pe) && pe.Code == "23505" && pe.ConstraintName == "oidc_identities_one_per_user" {
				return ErrOIDCHasLink
			} else if errors.As(err, &pe) && pe.Code == "23505" {
				return ErrOIDCAlreadyLinked
			} else if err != nil {
				return err
			}
			return s.audit(ctx, q, m, row.UserID, "auth.oidc_linked", "user", row.UserID.String(), map[string]any{"issuer": issuer})
		})
		return OIDCResult{Mode: "link", Next: c.Next}, err
	}

	var claims oidcClaims
	if err := idt.Claims(&claims.raw); err != nil {
		return OIDCResult{}, ErrOIDCFailed
	}
	claims.parse(s.oidc.cfg.GroupsClaim)
	if g := s.oidc.cfg.UserGroup; g != "" && !claims.in(g) {
		_ = s.audit(ctx, s.q, m, nil, "auth.oidc_not_allowed", "", "", map[string]any{"issuer": issuer})
		return OIDCResult{}, ErrOIDCNotAllowed
	}
	admin := s.oidc.cfg.AdminGroup != "" && claims.in(s.oidc.cfg.AdminGroup)

	var res SessionResult
	err = pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		q := s.q.WithTx(tx)
		u, err := s.oidcAccount(ctx, tx, q, m, issuer, idt.Subject, claims, admin)
		if err != nil {
			return err
		}
		if s.oidc.cfg.AdminGroup != "" && u.IsInstanceAdmin != admin {
			if err := s.syncInstanceAdmin(ctx, q, m, u, admin); err != nil {
				return err
			}
		}
		// External sign-on is a first factor here; accounts with TOTP still complete it.
		mfa, err := s.hasConfirmedTOTP(ctx, u.ID)
		if err != nil {
			return err
		}
		if res, err = s.newBrowserSession(ctx, q, u, "oidc", mfa, m); err != nil {
			return err
		}
		return s.audit(ctx, q, m, &u.ID, "auth.login", "user", u.ID.String(), map[string]any{"method": "oidc", "mfa_pending": mfa})
	})
	if errors.Is(err, ErrOIDCNotLinked) || errors.Is(err, ErrOIDCNotAllowed) {
		_ = s.audit(ctx, s.q, m, nil, "auth.oidc_not_linked", "", "", map[string]any{"issuer": issuer})
	}
	if err != nil {
		return OIDCResult{}, err
	}
	return OIDCResult{Mode: "login", Session: &res, Next: c.Next}, nil
}

type oidcClaims struct {
	raw           map[string]any
	email, name   string
	emailVerified bool
	groups        map[string]bool
}

func (c *oidcClaims) parse(groupsClaim string) {
	str := func(k string) string { v, _ := c.raw[k].(string); return strings.TrimSpace(v) }
	c.email = str("email")
	c.emailVerified, _ = c.raw["email_verified"].(bool)
	c.name = str("name")
	if c.name == "" {
		c.name = str("preferred_username")
	}
	c.groups = map[string]bool{}
	if groupsClaim == "" {
		groupsClaim = "groups"
	}
	switch v := c.raw[groupsClaim].(type) {
	case []any:
		for _, g := range v {
			if g, ok := g.(string); ok {
				c.groups[g] = true
			}
		}
	case string:
		c.groups[v] = true
	}
}

func (c *oidcClaims) in(group string) bool { return c.groups[group] }

// oidcAccount returns the account for (issuer, subject): the linked one; else an account
// with the same verified email, which it links; else a new account, which it provisions.
// Both need an email the provider marks verified. Before setup, only a member of the
// configured admin group can be provisioned, and becomes the instance administrator.
func (s *Service) oidcAccount(ctx context.Context, tx pgx.Tx, q *sqlcdb.Queries, m Meta, issuer, subject string, c oidcClaims, admin bool) (sqlcdb.User, error) {
	id, err := q.GetOIDCIdentity(ctx, sqlcdb.GetOIDCIdentityParams{Issuer: issuer, Subject: subject})
	if err == nil {
		if id.Status != "active" {
			return sqlcdb.User{}, ErrOIDCNotLinked
		}
		return q.GetUser(ctx, id.UserID)
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return sqlcdb.User{}, err
	}
	display, normalized, err := NormalizeEmail(c.email)
	if err != nil || !c.emailVerified {
		// No usable, provider-verified email: nothing to link or provision, so nobody can
		// claim an address they do not own (account pre-hijacking).
		return sqlcdb.User{}, ErrOIDCNotLinked
	}
	link := func(u sqlcdb.User, how string) (sqlcdb.User, error) {
		err := q.InsertOIDCIdentity(ctx, sqlcdb.InsertOIDCIdentityParams{Issuer: issuer, Subject: subject, UserID: u.ID})
		var pe *pgconn.PgError
		if errors.As(err, &pe) && pe.Code == "23505" {
			return sqlcdb.User{}, ErrOIDCNotLinked // the account is linked to another identity
		} else if err != nil {
			return sqlcdb.User{}, err
		}
		return u, s.audit(ctx, q, m, &u.ID, "auth.oidc_linked", "user", u.ID.String(), map[string]any{"issuer": issuer, "how": how})
	}
	existing, err := q.GetUserByEmail(ctx, normalized)
	if err == nil {
		if existing.Status != "active" || existing.Kind != "person" {
			return sqlcdb.User{}, ErrOIDCNotLinked
		}
		return link(existing, "verified_email")
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return sqlcdb.User{}, err
	}

	done, err := q.InstanceSetupCompleted(ctx) // FOR UPDATE: serializes claiming the instance
	if err != nil {
		return sqlcdb.User{}, err
	}
	first := !done
	// Claiming the instance without a setup token needs a configured admin group and membership of it.
	if first && !admin {
		return sqlcdb.User{}, ErrOIDCNotAllowed
	}
	name := plaintext.Clean(c.name)
	if name == "" || len([]rune(name)) > 200 {
		name = display
	}
	u, err := q.InsertUser(ctx, sqlcdb.InsertUserParams{Email: display, EmailNormalized: normalized, DisplayName: truncate(name, 200),
		IsInstanceAdmin: first || admin, WebauthnHandle: randomHandle()})
	if err != nil {
		return sqlcdb.User{}, err
	}
	if err := s.audit(ctx, q, m, &u.ID, "user.provisioned", "user", u.ID.String(), map[string]any{"issuer": issuer}); err != nil {
		return sqlcdb.User{}, err
	}
	if first {
		if err := q.MarkSetupCompleted(ctx); err != nil {
			return sqlcdb.User{}, err
		}
		if err := q.DeleteAllSetupTokens(ctx); err != nil {
			return sqlcdb.User{}, err
		}
		if err := s.audit(ctx, q, m, &u.ID, "instance.setup", "user", u.ID.String(), map[string]any{"method": "oidc"}); err != nil {
			return sqlcdb.User{}, err
		}
		if !s.noStarter {
			if err := s.tenant.Bootstrap(ctx, tx, u.ID, tenancy.AuditMeta{IP: m.IP, RequestID: m.RequestID}); err != nil {
				return sqlcdb.User{}, err
			}
			// Bootstrap scoped the transaction to the new workspace; the sign-in that follows writes instance rows.
			if _, err := tx.Exec(ctx, `SELECT set_config('schoty.workspace_id', '', true)`); err != nil {
				return sqlcdb.User{}, err
			}
		}
	}
	return link(u, "provisioned")
}

// syncInstanceAdmin applies the admin group to the account; it never removes the last
// active instance administrator.
func (s *Service) syncInstanceAdmin(ctx context.Context, q *sqlcdb.Queries, m Meta, u sqlcdb.User, admin bool) error {
	if !admin {
		others, err := q.CountOtherActiveAdmins(ctx, u.ID)
		if err != nil {
			return err
		}
		if others == 0 {
			return s.audit(ctx, q, m, &u.ID, "user.admin_kept_last", "user", u.ID.String(), nil)
		}
	}
	if err := q.SetUserInstanceAdmin(ctx, sqlcdb.SetUserInstanceAdminParams{ID: u.ID, IsInstanceAdmin: admin}); err != nil {
		return err
	}
	action := "user.admin_granted"
	if !admin {
		action = "user.admin_revoked"
	}
	return s.audit(ctx, q, m, &u.ID, action, "user", u.ID.String(), map[string]any{"source": "oidc_group"})
}

// SSOLink describes the account's single sign-on link, if any.
type SSOLink struct {
	Issuer   string
	LinkedAt time.Time
}

// SSOLinkOf returns the signed-in user's link, or nil.
func (s *Service) SSOLinkOf(ctx context.Context, p Principal) (*SSOLink, error) {
	row, err := s.q.GetUserOIDCIdentity(ctx, p.UserID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	} else if err != nil {
		return nil, err
	}
	return &SSOLink{Issuer: row.Issuer, LinkedAt: row.CreatedAt}, nil
}

// UnlinkSSO removes the account's single sign-on link after a recent sign-in.
func (s *Service) UnlinkSSO(ctx context.Context, m Meta, p Principal) error {
	if err := s.RequireRecentAuth(p); err != nil {
		return err
	}
	if has, err := s.HasPassword(ctx, p.UserID); err != nil {
		return err
	} else if !has {
		return ErrPasswordRequired // unlinking would leave no way to sign in
	}
	return s.tx(ctx, func(q *sqlcdb.Queries) error {
		n, err := q.DeleteUserOIDCIdentities(ctx, p.UserID)
		if err != nil {
			return err
		}
		if n == 0 {
			return ErrNotFound
		}
		return s.audit(ctx, q, m, &p.UserID, "auth.oidc_unlinked", "user", p.UserID.String(), nil)
	})
}

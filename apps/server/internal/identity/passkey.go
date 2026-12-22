package identity

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"strings"
	"time"

	"schoty/internal/db/sqlcdb"

	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

var (
	ErrPasskeyUnavailable = errors.New("identity: passkeys need an HTTPS base URL (or localhost)")
	ErrPasskeyFailed      = errors.New("identity: passkey could not be verified")
	ErrCeremonyExpired    = errors.New("identity: passkey request expired; try again")
)

const ceremonyTTL = 5 * time.Minute

// WithWebAuthn configures the relying party from the instance base URL. The RP ID is the
// base URL host; only that exact origin may complete ceremonies.
func WithWebAuthn(base *url.URL) Option {
	return func(s *Service) {
		if base == nil {
			return
		}
		host := strings.ToLower(base.Hostname())
		if base.Scheme != "https" && host != "localhost" {
			return // WebAuthn requires a secure context (docs/03)
		}
		wa, err := webauthn.New(&webauthn.Config{
			RPID: host, RPDisplayName: "Schoty",
			RPOrigins: []string{base.Scheme + "://" + strings.ToLower(base.Host)},
		})
		if err == nil {
			s.webauthn = wa
		}
	}
}

// PasskeysAvailable reports whether WebAuthn is configured (HTTPS or localhost base URL).
func (s *Service) PasskeysAvailable() bool { return s.webauthn != nil }

type waUser struct {
	u     sqlcdb.User
	creds []webauthn.Credential
}

func (w *waUser) WebAuthnID() []byte                         { return w.u.WebauthnHandle }
func (w *waUser) WebAuthnName() string                       { return w.u.Email }
func (w *waUser) WebAuthnDisplayName() string                { return w.u.DisplayName }
func (w *waUser) WebAuthnCredentials() []webauthn.Credential { return w.creds }

func (s *Service) loadWAUser(ctx context.Context, q *sqlcdb.Queries, u sqlcdb.User) (*waUser, error) {
	rows, err := q.ListPasskeys(ctx, u.ID)
	if err != nil {
		return nil, err
	}
	w := &waUser{u: u}
	for _, r := range rows {
		var c webauthn.Credential
		if err := json.Unmarshal(r.Credential, &c); err != nil {
			return nil, err
		}
		w.creds = append(w.creds, c)
	}
	return w, nil
}

func (s *Service) putCeremony(ctx context.Context, kind string, user *uuid.UUID, data *webauthn.SessionData) (string, error) {
	b, err := json.Marshal(data)
	if err != nil {
		return "", err
	}
	_ = s.q.DeleteExpiredCeremonies(ctx)
	id, hash := NewSecret()
	return id, s.q.InsertCeremony(ctx, sqlcdb.InsertCeremonyParams{IDHash: hash, Kind: kind, UserID: user, Data: b, ExpiresAt: s.now().Add(ceremonyTTL)})
}

func (s *Service) takeCeremony(ctx context.Context, q *sqlcdb.Queries, kind, id string) (*uuid.UUID, webauthn.SessionData, error) {
	var sd webauthn.SessionData
	if len(id) > 100 {
		return nil, sd, ErrCeremonyExpired
	}
	row, err := q.TakeCeremony(ctx, sqlcdb.TakeCeremonyParams{IDHash: HashSecret(id), Kind: kind})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, sd, ErrCeremonyExpired
	} else if err != nil {
		return nil, sd, err
	}
	return row.UserID, sd, json.Unmarshal(row.Data, &sd)
}

// BeginPasskeyRegistration returns WebAuthn creation options (JSON) and a ceremony id.
func (s *Service) BeginPasskeyRegistration(ctx context.Context, p Principal) (string, json.RawMessage, error) {
	if s.webauthn == nil {
		return "", nil, ErrPasskeyUnavailable
	}
	if err := s.RequireRecentAuth(p); err != nil {
		return "", nil, err
	}
	u, err := s.q.GetUser(ctx, p.UserID)
	if err != nil {
		return "", nil, err
	}
	if u.Kind != "person" {
		return "", nil, ErrForbidden
	}
	if _, err := addingFactor(ctx, s.q, p); err != nil {
		return "", nil, err
	}
	wu, err := s.loadWAUser(ctx, s.q, u)
	if err != nil {
		return "", nil, err
	}
	opts, sd, err := s.webauthn.BeginRegistration(wu,
		webauthn.WithAuthenticatorSelection(protocol.AuthenticatorSelection{ResidentKey: protocol.ResidentKeyRequirementRequired, UserVerification: protocol.VerificationRequired}),
		webauthn.WithResidentKeyRequirement(protocol.ResidentKeyRequirementRequired),
		webauthn.WithExclusions(webauthn.Credentials(wu.creds).CredentialDescriptors()))
	if err != nil {
		return "", nil, err
	}
	id, err := s.putCeremony(ctx, "passkey_register", &p.UserID, sd)
	if err != nil {
		return "", nil, err
	}
	b, err := json.Marshal(opts)
	return id, b, err
}

// FinishPasskeyRegistration verifies the attestation response (challenge, origin, RP ID,
// user verification) and stores the credential.
func (s *Service) FinishPasskeyRegistration(ctx context.Context, m Meta, p Principal, ceremony, name string, response []byte) error {
	if s.webauthn == nil {
		return ErrPasskeyUnavailable
	}
	if err := s.RequireRecentAuth(p); err != nil {
		return err
	}
	parsed, err := protocol.ParseCredentialCreationResponseBody(bytes.NewReader(response))
	if err != nil {
		return ErrPasskeyFailed
	}
	name = truncate(strings.TrimSpace(name), 100)
	// Ceremonies are consumed before verification (committed), so a failed response
	// cannot be retried against the same challenge.
	owner, sd, err := s.takeCeremony(ctx, s.q, "passkey_register", ceremony)
	if err != nil {
		return err
	}
	if owner == nil || *owner != p.UserID {
		return ErrCeremonyExpired
	}
	return s.sessionsEnded(p.UserID, s.tx(ctx, func(q *sqlcdb.Queries) error {
		u, err := q.GetUser(ctx, p.UserID)
		if err != nil {
			return err
		}
		first, err := addingFactor(ctx, q, p)
		if err != nil {
			return err
		}
		wu, err := s.loadWAUser(ctx, q, u)
		if err != nil {
			return err
		}
		cred, err := s.webauthn.CreateCredential(wu, sd, parsed)
		if err != nil {
			return ErrPasskeyFailed
		}
		b, err := json.Marshal(cred)
		if err != nil {
			return err
		}
		err = q.InsertPasskey(ctx, sqlcdb.InsertPasskeyParams{CredentialID: cred.ID, UserID: p.UserID, Name: name, Credential: b})
		var pe *pgconn.PgError
		if errors.As(err, &pe) && pe.Code == "23505" {
			return ErrPasskeyFailed // credential already registered (to anyone)
		} else if err != nil {
			return err
		}
		if first {
			if err := q.MarkSessionSecondFactor(ctx, p.SessionID); err != nil {
				return err
			}
			if err := s.endOtherSessions(ctx, q, m, p.UserID, p.UserID, p.SessionID, "second_factor_enabled"); err != nil {
				return err
			}
		}
		return s.audit(ctx, q, m, &p.UserID, "passkey.registered", "user", p.UserID.String(), nil)
	}))
}

// BeginPasskeyLogin returns discoverable-credential request options (no account hint, so
// the response reveals nothing about which accounts exist).
func (s *Service) BeginPasskeyLogin(ctx context.Context, m Meta) (string, json.RawMessage, error) {
	if s.webauthn == nil {
		return "", nil, ErrPasskeyUnavailable
	}
	if !s.loginIP.Allow("ip:" + m.IP.String()) {
		return "", nil, ErrRateLimited
	}
	opts, sd, err := s.webauthn.BeginDiscoverableLogin(webauthn.WithUserVerification(protocol.VerificationRequired))
	if err != nil {
		return "", nil, err
	}
	id, err := s.putCeremony(ctx, "passkey_login", nil, sd)
	if err != nil {
		return "", nil, err
	}
	b, err := json.Marshal(opts)
	return id, b, err
}

// FinishPasskeyLogin verifies the assertion and opens a full session: a user-verified
// passkey is phishing-resistant multi-factor, so no TOTP step follows.
func (s *Service) FinishPasskeyLogin(ctx context.Context, m Meta, ceremony string, response []byte) (SessionResult, error) {
	if s.webauthn == nil {
		return SessionResult{}, ErrPasskeyUnavailable
	}
	parsed, err := protocol.ParseCredentialRequestResponseBody(bytes.NewReader(response))
	if err != nil {
		return SessionResult{}, ErrPasskeyFailed
	}
	_, sd, err := s.takeCeremony(ctx, s.q, "passkey_login", ceremony)
	if err != nil {
		return SessionResult{}, err
	}
	var res SessionResult
	err = s.tx(ctx, func(q *sqlcdb.Queries) error {
		var found *waUser
		handler := func(_, userHandle []byte) (webauthn.User, error) {
			u, err := q.GetUserByWebAuthnHandle(ctx, userHandle)
			if err != nil || u.Status != "active" || u.Kind != "person" {
				return nil, ErrPasskeyFailed
			}
			found, err = s.loadWAUser(ctx, q, u)
			return found, err
		}
		_, cred, err := s.webauthn.ValidatePasskeyLogin(handler, sd, parsed)
		if err != nil || found == nil || cred.Authenticator.CloneWarning {
			_ = s.audit(ctx, s.q, m, nil, "auth.passkey_failed", "", "", nil)
			return ErrPasskeyFailed
		}
		b, err := json.Marshal(cred)
		if err != nil {
			return err
		}
		if err := q.UpdatePasskeyUse(ctx, sqlcdb.UpdatePasskeyUseParams{CredentialID: cred.ID, Credential: b}); err != nil {
			return err
		}
		if res, err = s.newBrowserSession(ctx, q, found.u, "passkey", false, m); err != nil {
			return err
		}
		return s.audit(ctx, q, m, &found.u.ID, "auth.login", "user", found.u.ID.String(), map[string]any{"method": "passkey"})
	})
	return res, err
}

func (s *Service) Passkeys(ctx context.Context, p Principal) ([]sqlcdb.PasskeyCredential, error) {
	return s.q.ListPasskeys(ctx, p.UserID)
}

func (s *Service) DeletePasskey(ctx context.Context, m Meta, p Principal, credentialID []byte) error {
	if err := s.RequireRecentAuth(p); err != nil {
		return err
	}
	return s.tx(ctx, func(q *sqlcdb.Queries) error {
		if err := removingFactor(ctx, q, p); err != nil {
			return err
		}
		n, err := q.DeletePasskey(ctx, sqlcdb.DeletePasskeyParams{CredentialID: credentialID, UserID: p.UserID})
		if err != nil {
			return err
		}
		if n == 0 {
			return ErrNotFound
		}
		return s.audit(ctx, q, m, &p.UserID, "passkey.deleted", "user", p.UserID.String(), nil)
	})
}

package identity

import (
	"context"
	"errors"
	"strings"
	"time"

	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

var (
	ErrForbidden    = errors.New("identity: not allowed")
	ErrInvalidToken = errors.New("identity: invalid, used or expired link")
)

const (
	InviteTTL        = 7 * 24 * time.Hour
	PasswordResetTTL = 24 * time.Hour
)

// RequireInstanceAdmin returns ErrForbidden unless p is an active instance administrator.
func (s *Service) RequireInstanceAdmin(ctx context.Context, p Principal) error {
	return s.requireAdmin(ctx, p)
}

// requireAdmin re-reads the caller so revoked admin rights take effect immediately.
func (s *Service) requireAdmin(ctx context.Context, p Principal) error {
	u, err := s.q.GetUser(ctx, p.UserID)
	if err != nil {
		return err
	}
	if !u.IsInstanceAdmin || u.Status != "active" {
		return ErrForbidden
	}
	return nil
}

type InviteResult struct {
	Invite sqlcdb.Invite
	Token  string // shown once; only the hash is stored
}

// CreateInvite issues a single-use invitation bound to one email address. Delivery is
// manual (copy the link); Schoty needs no mail server. This endpoint issues instance-only invitations.
func (s *Service) CreateInvite(ctx context.Context, m Meta, p Principal, email string) (InviteResult, error) {
	if err := s.requireAdmin(ctx, p); err != nil {
		return InviteResult{}, err
	}
	if err := s.RequireRecentAuth(p); err != nil {
		return InviteResult{}, err
	}
	_, normalized, err := NormalizeEmail(email)
	if err != nil {
		return InviteResult{}, err
	}
	if _, err := s.q.GetUserByEmail(ctx, normalized); err == nil {
		return InviteResult{}, ErrEmailTaken
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return InviteResult{}, err
	}
	token, hash := NewSecret()
	var inv sqlcdb.Invite
	err = s.tx(ctx, func(q *sqlcdb.Queries) error {
		var err error
		if inv, err = q.InsertInvite(ctx, sqlcdb.InsertInviteParams{TokenHash: hash, EmailNormalized: normalized, CreatedBy: p.UserID, ExpiresAt: s.now().Add(InviteTTL)}); err != nil {
			return err
		}
		return s.audit(ctx, q, m, &p.UserID, "invite.created", "invite", inv.ID.String(), nil)
	})
	return InviteResult{Invite: inv, Token: token}, err
}

func (s *Service) Invites(ctx context.Context, p Principal) ([]sqlcdb.Invite, error) {
	if err := s.requireAdmin(ctx, p); err != nil {
		return nil, err
	}
	return s.q.ListOpenInvites(ctx)
}

func (s *Service) RevokeInvite(ctx context.Context, m Meta, p Principal, id uuid.UUID) error {
	if err := s.requireAdmin(ctx, p); err != nil {
		return err
	}
	return s.tx(ctx, func(q *sqlcdb.Queries) error {
		n, err := q.RevokeInvite(ctx, id)
		if err != nil {
			return err
		}
		if n == 0 {
			return ErrNotFound
		}
		return s.audit(ctx, q, m, &p.UserID, "invite.revoked", "invite", id.String(), nil)
	})
}

// RedeemInvite creates the invited account (email fixed by the invite) and signs it in.
func (s *Service) RedeemInvite(ctx context.Context, m Meta, token, name, password string) (SessionResult, error) {
	name = strings.TrimSpace(name)
	if name == "" || len([]rune(name)) > 200 {
		return SessionResult{}, ErrInvalidName
	}
	if err := ValidatePassword(password); err != nil {
		return SessionResult{}, err
	}
	if len(token) > 100 {
		return SessionResult{}, ErrInvalidToken
	}
	hash, err := HashPassword(password)
	if err != nil {
		return SessionResult{}, err
	}
	var res SessionResult
	err = s.tx(ctx, func(q *sqlcdb.Queries) error {
		inv, err := q.ClaimInvite(ctx, HashSecret(token)) // row-level single use
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrInvalidToken
		} else if err != nil {
			return err
		}
		u, err := q.InsertUser(ctx, sqlcdb.InsertUserParams{Email: inv.EmailNormalized, EmailNormalized: inv.EmailNormalized, DisplayName: name, WebauthnHandle: randomHandle()})
		var pe *pgconn.PgError
		if errors.As(err, &pe) && pe.Code == "23505" {
			return ErrEmailTaken
		} else if err != nil {
			return err
		}
		if err := q.SetInviteUser(ctx, sqlcdb.SetInviteUserParams{ID: inv.ID, RedeemedUserID: &u.ID}); err != nil {
			return err
		}
		if err := q.UpsertPassword(ctx, sqlcdb.UpsertPasswordParams{UserID: u.ID, Hash: hash}); err != nil {
			return err
		}
		if res, err = s.newBrowserSession(ctx, q, u, "invite", false, m); err != nil {
			return err
		}
		return s.audit(ctx, q, m, &u.ID, "invite.redeemed", "invite", inv.ID.String(), nil)
	})
	return res, err
}

// CreatePasswordReset is the owner-assisted recovery path (docs/03): an admin issues a
// one-time link. It never disables TOTP or passkeys, so it cannot bypass a second factor.
func (s *Service) CreatePasswordReset(ctx context.Context, m Meta, p Principal, user uuid.UUID) (string, time.Time, error) {
	if err := s.requireAdmin(ctx, p); err != nil {
		return "", time.Time{}, err
	}
	// A stolen or idle admin session must not be enough to take over other accounts.
	if err := s.RequireRecentAuth(p); err != nil {
		return "", time.Time{}, err
	}
	if u, err := s.q.GetUser(ctx, user); errors.Is(err, pgx.ErrNoRows) || err == nil && u.Kind != "person" {
		return "", time.Time{}, ErrNotFound // service identities have no password to reset
	} else if err != nil {
		return "", time.Time{}, err
	}
	token, hash := NewSecret()
	exp := s.now().Add(PasswordResetTTL)
	err := s.tx(ctx, func(q *sqlcdb.Queries) error {
		if err := q.InsertPasswordReset(ctx, sqlcdb.InsertPasswordResetParams{TokenHash: hash, UserID: user, CreatedBy: p.UserID, ExpiresAt: exp}); err != nil {
			return err
		}
		return s.audit(ctx, q, m, &p.UserID, "password.reset_issued", "user", user.String(), nil)
	})
	return token, exp, err
}

// ResetPassword sets a new password and signs the account out everywhere.
func (s *Service) ResetPassword(ctx context.Context, m Meta, token, password string) error {
	if err := ValidatePassword(password); err != nil {
		return err
	}
	if len(token) > 100 {
		return ErrInvalidToken
	}
	hash, err := HashPassword(password)
	if err != nil {
		return err
	}
	return s.tx(ctx, func(q *sqlcdb.Queries) error {
		user, err := q.ClaimPasswordReset(ctx, HashSecret(token))
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrInvalidToken
		} else if err != nil {
			return err
		}
		if u, err := q.GetUser(ctx, user); err != nil || u.Kind != "person" {
			return ErrInvalidToken
		}
		if err := q.UpsertPassword(ctx, sqlcdb.UpsertPasswordParams{UserID: user, Hash: hash}); err != nil {
			return err
		}
		if err := q.RevokeAllUserSessions(ctx, user); err != nil {
			return err
		}
		// Signing out everywhere includes the account's API tokens in every organization.
		revoked, err := q.RevokeUserAPITokens(ctx, user)
		if err != nil {
			return err
		}
		if revoked > 0 {
			if err := s.audit(ctx, q, m, &user, "api_token.revoked_all", "user", user.String(), map[string]any{"count": revoked, "reason": "password_reset"}); err != nil {
				return err
			}
		}
		// Other reset links and pending native sign-in codes die with the old password;
		// single sign-on links are removed too, so access can only resume through this
		// password (and the second factor, if any).
		if err := q.DeleteUserPasswordResets(ctx, user); err != nil {
			return err
		}
		if err := q.DeleteUserAuthCodes(ctx, user); err != nil {
			return err
		}
		if _, err := q.DeleteUserOIDCIdentities(ctx, user); err != nil {
			return err
		}
		return s.audit(ctx, q, m, &user, "password.reset", "user", user.String(), nil)
	})
}

package identity

import (
	"context"
	"errors"
	"time"

	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

var (
	ErrForbidden    = errors.New("identity: not allowed")
	ErrInvalidToken = errors.New("identity: invalid, used or expired link")
	// ErrAccountDisabled is only answered to the holder of a valid password reset token.
	ErrAccountDisabled = errors.New("identity: the account is disabled")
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
	_, normalized, err := newEmail(email)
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
		// One open invitation per address, as for workspace invitations (A03-16).
		if err := q.LockInviteEmail(ctx, normalized); err != nil {
			return err
		}
		if open, err := q.HasOpenInvite(ctx, normalized); err != nil {
			return err
		} else if open {
			return ErrInviteExists
		}
		var err error
		if inv, err = q.InsertInvite(ctx, sqlcdb.InsertInviteParams{TokenHash: hash, EmailNormalized: normalized, CreatedBy: p.UserID, ExpiresAt: s.now().Add(InviteTTL)}); err != nil {
			return err
		}
		return s.audit(ctx, q, m, &p.UserID, "invite.created", "invite", inv.ID.String(), nil)
	})
	return InviteResult{Invite: inv, Token: token}, err
}

// Invites lists the open instance invitations, newest first, from the one after before.
func (s *Service) Invites(ctx context.Context, p Principal, before *uuid.UUID, limit int32) ([]sqlcdb.Invite, error) {
	if err := s.requireAdmin(ctx, p); err != nil {
		return nil, err
	}
	return s.q.ListOpenInvites(ctx, sqlcdb.ListOpenInvitesParams{BeforeID: before, PageSize: limit})
}

func (s *Service) RevokeInvite(ctx context.Context, m Meta, p Principal, id uuid.UUID) error {
	if err := s.requireAdmin(ctx, p); err != nil {
		return err
	}
	if err := s.RequireRecentAuth(p); err != nil {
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
	if !s.credentialIP.Allow("ip:" + m.IP.String()) {
		return SessionResult{}, ErrRateLimited
	}
	name, err := personName(name, "")
	if err != nil {
		return SessionResult{}, err
	}
	if err := ValidatePassword(password); err != nil {
		return SessionResult{}, err
	}
	if len(token) > 100 {
		return SessionResult{}, ErrInvalidToken
	}
	if err := s.tokenOpen(ctx, `SELECT EXISTS (SELECT 1 FROM invites WHERE token_hash = $1 AND redeemed_at IS NULL AND revoked_at IS NULL AND expires_at > now())`, token); err != nil {
		return SessionResult{}, err
	}
	hash, err := hashPassword(ctx, password)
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

// tokenOpen pre-checks that the single-use token is still open (query takes its hash), so a
// guessed or used token is refused before the password is hashed (ID-2). The claim in the
// transaction stays authoritative. Returns ErrInvalidToken when it is not open.
func (s *Service) tokenOpen(ctx context.Context, query, token string) error {
	var open bool
	if err := s.pool.QueryRow(ctx, query, HashSecret(token)).Scan(&open); err != nil {
		return err
	}
	if !open {
		return ErrInvalidToken
	}
	return nil
}

// CreatePasswordReset is the owner-assisted recovery path (docs/03): an admin issues a
// one-time link. It keeps TOTP and passkeys: an account with TOTP still completes it after
// the new password, but a passkey-only account signs in with the password alone. Under an
// workspace's two-factor policy such a password sign-in is refused (ADR 0066), so the
// reset alone cannot satisfy the policy; outside it, the reset gives full access.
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

// HostPasswordReset is the recovery path for a lost password when no administrator can sign
// in (ADR 0134): `schoty admin reset-password <email>`, run on the host, issues the same
// one-time reset token an administrator would and signs the account out of every session at
// once. Access to the host (database credentials) is the authority, so there is no principal;
// the reset row names the account itself as its creator and the audit row has no actor.
func (s *Service) HostPasswordReset(ctx context.Context, m Meta, email string) (string, time.Time, error) {
	_, normalized, err := NormalizeEmail(email)
	if err != nil {
		return "", time.Time{}, err
	}
	u, err := s.q.GetUserByEmail(ctx, normalized)
	if errors.Is(err, pgx.ErrNoRows) || err == nil && u.Kind != "person" {
		return "", time.Time{}, ErrNotFound
	} else if err != nil {
		return "", time.Time{}, err
	}
	token, hash := NewSecret()
	exp := s.now().Add(PasswordResetTTL)
	err = s.tx(ctx, func(q *sqlcdb.Queries) error {
		if err := q.InsertPasswordReset(ctx, sqlcdb.InsertPasswordResetParams{TokenHash: hash, UserID: u.ID, CreatedBy: u.ID, ExpiresAt: exp}); err != nil {
			return err
		}
		if err := q.RevokeAllUserSessions(ctx, u.ID); err != nil {
			return err
		}
		return s.audit(ctx, q, m, nil, "password.reset_issued", "user", u.ID.String(), map[string]any{"via": "host_cli", "sessions_revoked": true})
	})
	return token, exp, err
}

// ResetPassword sets a new password and signs the account out everywhere.
func (s *Service) ResetPassword(ctx context.Context, m Meta, token, password string) error {
	if !s.credentialIP.Allow("ip:" + m.IP.String()) {
		return ErrRateLimited
	}
	if err := ValidatePassword(password); err != nil {
		return err
	}
	if len(token) > 100 {
		return ErrInvalidToken
	}
	if err := s.tokenOpen(ctx, `SELECT EXISTS (SELECT 1 FROM password_resets WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now())`, token); err != nil {
		return err
	}
	hash, err := hashPassword(ctx, password)
	if err != nil {
		return err
	}
	var user uuid.UUID
	err = s.tx(ctx, func(q *sqlcdb.Queries) error {
		var err error
		user, err = q.ClaimPasswordReset(ctx, HashSecret(token))
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrInvalidToken
		} else if err != nil {
			return err
		}
		if u, err := q.GetUser(ctx, user); err != nil || u.Kind != "person" {
			return ErrInvalidToken
		} else if u.Status != "active" {
			// A new password would not sign in either, and that answer cannot say why (QA P21-006). Nothing changes, the
			// claim included, so the token works once an administrator has enabled the account.
			return ErrAccountDisabled
		}
		if err := q.UpsertPassword(ctx, sqlcdb.UpsertPasswordParams{UserID: user, Hash: hash}); err != nil {
			return err
		}
		if err := q.RevokeAllUserSessions(ctx, user); err != nil {
			return err
		}
		// Signing out everywhere includes the account's API tokens in every workspace.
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
		// password (and TOTP, if enrolled).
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
	return s.sessionsEnded(user, err)
}

package identity

import (
	"context"
	"errors"

	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// ErrPasswordRequired: the action would leave the account with no way to sign in.
var ErrPasswordRequired = errors.New("identity: set a password first")

// HasPassword reports whether the account can sign in with a password.
func (s *Service) HasPassword(ctx context.Context, user uuid.UUID) (bool, error) {
	_, err := s.q.GetPasswordHash(ctx, user)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	return err == nil, err
}

// ChangePassword sets the caller's password without email. With a password already set the
// current one is required (rate limited like re-authentication); an account without one (made
// through single sign-on) needs a recent sign-in instead. Other sessions are signed out.
func (s *Service) ChangePassword(ctx context.Context, m Meta, p Principal, current, next string) error {
	if p.TokenID != uuid.Nil || p.SessionID == uuid.Nil {
		return ErrForbidden
	}
	if err := ValidatePassword(next); err != nil {
		return err
	}
	has, err := s.HasPassword(ctx, p.UserID)
	if err != nil {
		return err
	}
	if has {
		if current == "" {
			return ErrInvalidLogin
		}
		if err := s.Reauthenticate(ctx, m, p, current); err != nil {
			return err
		}
	} else if err := s.RequireRecentAuth(p); err != nil {
		return err
	}
	hash, err := hashPassword(ctx, next)
	if err != nil {
		return err
	}
	return s.sessionsEnded(p.UserID, s.tx(ctx, func(q *sqlcdb.Queries) error {
		if u, err := q.GetUser(ctx, p.UserID); err != nil || u.Kind != "person" || u.Status != "active" {
			return ErrForbidden
		}
		if err := q.UpsertPassword(ctx, sqlcdb.UpsertPasswordParams{UserID: p.UserID, Hash: hash}); err != nil {
			return err
		}
		if err := q.RevokeOtherUserSessions(ctx, sqlcdb.RevokeOtherUserSessionsParams{UserID: p.UserID, ID: p.SessionID}); err != nil {
			return err
		}
		if err := q.DeleteUserPasswordResets(ctx, p.UserID); err != nil {
			return err
		}
		action := "password.changed"
		if !has {
			action = "password.set"
		}
		return s.audit(ctx, q, m, &p.UserID, action, "user", p.UserID.String(), nil)
	}))
}

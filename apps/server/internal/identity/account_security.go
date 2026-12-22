package identity

import (
	"context"
	"errors"
	"strings"

	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Account self-service for sign-in methods and sessions (ADR 0102).

// RecoveryCodesLeft counts the caller's unused recovery codes (0 without an authenticator).
func (s *Service) RecoveryCodesLeft(ctx context.Context, p Principal) (int32, error) {
	return s.q.CountUnusedRecoveryCodes(ctx, p.UserID)
}

// RegenerateRecoveryCodes replaces every recovery code, used or not, with a fresh set. It needs a
// confirmed authenticator, recent authentication and, since a recovery code is a second factor, a
// session that signed in with one (ADR 0066), like removing or adding a factor.
func (s *Service) RegenerateRecoveryCodes(ctx context.Context, m Meta, p Principal) ([]string, error) {
	if err := s.RequireRecentAuth(p); err != nil {
		return nil, err
	}
	var codes []string
	err := s.tx(ctx, func(q *sqlcdb.Queries) error {
		f, err := q.GetTOTPForUpdate(ctx, p.UserID)
		if errors.Is(err, pgx.ErrNoRows) || err == nil && f.ConfirmedAt == nil {
			return ErrTOTPState
		} else if err != nil {
			return err
		}
		if err := removingFactor(ctx, q, p); err != nil {
			return err
		}
		if codes, err = s.replaceRecoveryCodes(ctx, q, p); err != nil {
			return err
		}
		return s.audit(ctx, q, m, &p.UserID, "mfa.recovery_codes_regenerated", "user", p.UserID.String(), nil)
	})
	return codes, err
}

// RenamePasskey changes the label of one of the caller's passkeys (trimmed, at most 100
// characters; the handler refuses a blank one, A02-15). A label is not a sign-in factor, so no
// recent authentication is needed; the change is audited.
func (s *Service) RenamePasskey(ctx context.Context, m Meta, p Principal, credentialID []byte, name string) error {
	name = truncate(strings.TrimSpace(name), 100)
	return s.tx(ctx, func(q *sqlcdb.Queries) error {
		n, err := q.RenamePasskey(ctx, sqlcdb.RenamePasskeyParams{CredentialID: credentialID, UserID: p.UserID, Name: name})
		if err != nil {
			return err
		}
		if n == 0 {
			return ErrNotFound
		}
		return s.audit(ctx, q, m, &p.UserID, "passkey.renamed", "user", p.UserID.String(), nil)
	})
}

// RevokeOtherSessions ends every session of the caller but the current one, browser and native,
// in one statement (A01-8). It returns how many of the ended sessions Account › Sessions listed: a
// sign-in waiting at the code prompt ends too but is not counted (A02-14, ADR 0127); the audit row
// counts all. API tokens are not sessions and stay.
func (s *Service) RevokeOtherSessions(ctx context.Context, m Meta, p Principal) (int64, error) {
	var n sqlcdb.RevokeMyOtherSessionsCountedRow
	err := s.tx(ctx, func(q *sqlcdb.Queries) error {
		var err error
		if n, err = q.RevokeMyOtherSessionsCounted(ctx, sqlcdb.RevokeMyOtherSessionsCountedParams{UserID: p.UserID, ID: p.SessionID}); err != nil {
			return err
		}
		return s.audit(ctx, q, m, &p.UserID, "auth.other_sessions_revoked", "user", p.UserID.String(), map[string]any{"count": n.Revoked})
	})
	return n.Listed, s.sessionsEnded(p.UserID, err)
}

// endOtherSessions ends every session of target but keep (uuid.Nil keeps none), browser and native, when
// the account's second factor changes under them: a session opened before it keeps the strength it had
// (ADR 0120). It is audited, with the number ended, when any was. API tokens are not sessions and stay.
func (s *Service) endOtherSessions(ctx context.Context, q *sqlcdb.Queries, m Meta, actor, target, keep uuid.UUID, reason string) error {
	n, err := q.RevokeMyOtherSessions(ctx, sqlcdb.RevokeMyOtherSessionsParams{UserID: target, ID: keep})
	if err != nil {
		return err
	}
	if keep == uuid.Nil {
		if err := q.DeleteUserAuthCodes(ctx, target); err != nil {
			return err
		}
	}
	if n == 0 {
		return nil
	}
	return s.audit(ctx, q, m, &actor, "auth.other_sessions_revoked", "user", target.String(), map[string]any{"count": n, "reason": reason})
}

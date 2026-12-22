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

// Instance administrators manage every person's account and security settings (ADR 0081).
// Every change needs recent authentication and is recorded in the instance audit log.

var (
	ErrLastAdmin      = errors.New("identity: the last active instance administrator cannot be removed")
	ErrInvalidStatus  = errors.New("identity: status must be active or disabled")
	ErrSelfManagement = errors.New("identity: you cannot disable yourself or remove your own administrator rights")
	ErrSoleOwner      = errors.New("identity: the person is the only active owner of a workspace")
)

// SoleOwnerError names the live workspaces whose only active owner an operation would
// disable (ADR 0010); it is ErrSoleOwner.
type SoleOwnerError struct{ Workspaces []string }

func (e *SoleOwnerError) Error() string {
	return ErrSoleOwner.Error() + ": " + strings.Join(e.Workspaces, ", ")
}

func (e *SoleOwnerError) Is(target error) bool { return target == ErrSoleOwner }

// AdminUser is one person as an instance administrator sees them.
type AdminUser struct {
	ID              uuid.UUID
	Email, Name     string
	Status          string
	IsInstanceAdmin bool
	HasPassword     bool
	SSOLinked       bool
	TOTP            bool
	Passkeys        int64
	CreatedAt       time.Time
	// ImportPlaceholder: a disabled account an import made for somebody absent (ADR 0181).
	ImportPlaceholder bool
}

func (s *Service) adminCheck(ctx context.Context, p Principal) error {
	if p.TokenID != uuid.Nil {
		return ErrForbidden
	}
	if err := s.requireAdmin(ctx, p); err != nil {
		return err
	}
	return nil
}

// AdminUsers lists people (not service identities), oldest first.
func (s *Service) AdminUsers(ctx context.Context, p Principal, after uuid.UUID, limit int32) ([]AdminUser, error) {
	if err := s.adminCheck(ctx, p); err != nil {
		return nil, err
	}
	rows, err := s.q.AdminListUsers(ctx, sqlcdb.AdminListUsersParams{AfterID: after, PageSize: limit})
	if err != nil {
		return nil, err
	}
	out := make([]AdminUser, 0, len(rows))
	for _, r := range rows {
		out = append(out, AdminUser{ID: r.ID, Email: r.Email, Name: r.DisplayName, Status: r.Status, IsInstanceAdmin: r.IsInstanceAdmin,
			HasPassword: r.HasPassword, SSOLinked: r.SsoLinked, TOTP: r.Totp, Passkeys: r.Passkeys, CreatedAt: r.CreatedAt,
			ImportPlaceholder: r.ImportPlaceholder})
	}
	return out, nil
}

// AdminUserUpdate holds the fields to change; nil leaves a field as it is.
type AdminUserUpdate struct {
	DisplayName, Email, Status *string
	IsInstanceAdmin            *bool
}

// AdminUpdateUser changes a person's name, email, status or administrator flag. Disabling
// signs them out everywhere, API tokens included. The last active administrator stays.
func (s *Service) AdminUpdateUser(ctx context.Context, m Meta, p Principal, target uuid.UUID, in AdminUserUpdate) error {
	if err := s.adminCheck(ctx, p); err != nil {
		return err
	}
	if err := s.RequireRecentAuth(p); err != nil {
		return err
	}
	return s.sessionsEnded(target, pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		q := s.q.WithTx(tx)
		u, err := q.GetUser(ctx, target)
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && u.Kind != "person") {
			return ErrNotFound
		} else if err != nil {
			return err
		}
		name, email, normalized, status, admin := u.DisplayName, u.Email, u.EmailNormalized, u.Status, u.IsInstanceAdmin
		if in.DisplayName != nil {
			if name, err = personName(*in.DisplayName, u.DisplayName); err != nil {
				return err
			}
		}
		if in.Email != nil && *in.Email != u.Email {
			if email, normalized, err = newEmail(*in.Email); err != nil {
				return err
			}
		}
		if in.Status != nil {
			if status = *in.Status; status != "active" && status != "disabled" {
				return ErrInvalidStatus
			}
		}
		if in.IsInstanceAdmin != nil {
			admin = *in.IsInstanceAdmin
		}
		// What changed, each with its old and new value (QA P21-012): a rename must not read like a demotion. Names and
		// addresses are only said to have changed.
		changes := map[string]any{}
		if name != u.DisplayName {
			changes["name"] = true
		}
		if email != u.Email {
			changes["email"] = true
		}
		if status != u.Status {
			changes["status"] = map[string]any{"from": u.Status, "to": status}
		}
		if admin != u.IsInstanceAdmin {
			changes["instance_admin"] = map[string]any{"from": u.IsInstanceAdmin, "to": admin}
		}
		if len(changes) == 0 {
			return nil // an update that changes nothing does nothing (ADR 0174)
		}
		losesAdmin := u.IsInstanceAdmin && u.Status == "active" && (!admin || status != "active")
		if losesAdmin && target == p.UserID {
			return ErrSelfManagement
		}
		if losesAdmin {
			if n, err := q.CountOtherActiveAdmins(ctx, target); err != nil {
				return err
			} else if n == 0 {
				return ErrLastAdmin
			}
		}
		// ADR 0010: account deactivation keeps every workspace's last active owner.
		if status == "disabled" && u.Status == "active" {
			if owned, err := soleOwnerships(ctx, tx, target); err != nil {
				return err
			} else if len(owned) > 0 {
				return &SoleOwnerError{Workspaces: owned}
			}
		}
		_, err = q.AdminUpdateUser(ctx, sqlcdb.AdminUpdateUserParams{ID: target, DisplayName: name, Email: email, EmailNormalized: normalized, Status: status, IsInstanceAdmin: admin})
		var pe *pgconn.PgError
		if errors.As(err, &pe) && pe.Code == "23505" {
			return ErrEmailTaken
		} else if err != nil {
			return err
		}
		if status == "disabled" && u.Status != "disabled" {
			if err := s.signOutEverywhere(ctx, q, m, p, target, "disabled"); err != nil {
				return err
			}
		}
		return s.audit(ctx, q, m, &p.UserID, "admin.user_updated", "user", target.String(), changes)
	}))
}

// AdminSetPassword sets a person's password without email and signs them out everywhere.
func (s *Service) AdminSetPassword(ctx context.Context, m Meta, p Principal, target uuid.UUID, password string) error {
	// The caller is checked before the password, so a person who is not an administrator
	// learns nothing from the answer (QA A16-1).
	if err := s.requireAdmin(ctx, p); err != nil {
		return err
	}
	if err := ValidatePassword(password); err != nil {
		return err
	}
	hash, err := hashPassword(ctx, password)
	if err != nil {
		return err
	}
	return s.sessionsEnded(target, s.adminPerson(ctx, p, target, func(q *sqlcdb.Queries) error {
		if err := selfFactorChange(ctx, q, p, target); err != nil {
			return err
		}
		if err := q.UpsertPassword(ctx, sqlcdb.UpsertPasswordParams{UserID: target, Hash: hash}); err != nil {
			return err
		}
		if err := q.DeleteUserPasswordResets(ctx, target); err != nil {
			return err
		}
		if target != p.UserID {
			if err := s.signOutEverywhere(ctx, q, m, p, target, "admin_password"); err != nil {
				return err
			}
		}
		return s.audit(ctx, q, m, &p.UserID, "admin.user_password_set", "user", target.String(), nil)
	}))
}

// selfFactorChange guards an administrator setting their own password or resetting their
// own second factor: when the account has a second factor, the session must have signed in
// with it, as for changing one's own sign-in methods (ADR 0066, ADR 0098). Otherwise a stolen
// password could replace the factor and then satisfy every workspace's two-factor policy.
func selfFactorChange(ctx context.Context, q *sqlcdb.Queries, p Principal, target uuid.UUID) error {
	if target != p.UserID {
		return nil
	}
	return removingFactor(ctx, q, p)
}

// AdminResetTwoFactor removes a person's authenticator, recovery codes and passkeys.
func (s *Service) AdminResetTwoFactor(ctx context.Context, m Meta, p Principal, target uuid.UUID) error {
	return s.sessionsEnded(target, s.adminPerson(ctx, p, target, func(q *sqlcdb.Queries) error {
		if err := selfFactorChange(ctx, q, p, target); err != nil {
			return err
		}
		for _, del := range []func(context.Context, uuid.UUID) error{q.DeleteTOTP, q.DeleteRecoveryCodes, q.DeleteUserPasskeys} {
			if err := del(ctx, target); err != nil {
				return err
			}
		}
		// Sessions opened with the removed factors end; an administrator resetting their own keeps this one (ADR 0120).
		keep := uuid.Nil
		if target == p.UserID {
			keep = p.SessionID
		}
		if err := s.endOtherSessions(ctx, q, m, p.UserID, target, keep, "admin_two_factor_reset"); err != nil {
			return err
		}
		return s.audit(ctx, q, m, &p.UserID, "admin.user_two_factor_reset", "user", target.String(), nil)
	}))
}

// AdminSignOut ends all of a person's sessions and API tokens.
func (s *Service) AdminSignOut(ctx context.Context, m Meta, p Principal, target uuid.UUID) error {
	return s.sessionsEnded(target, s.adminPerson(ctx, p, target, func(q *sqlcdb.Queries) error {
		return s.signOutEverywhere(ctx, q, m, p, target, "admin")
	}))
}

// AdminUnlinkSSO removes a person's single sign-on link.
func (s *Service) AdminUnlinkSSO(ctx context.Context, m Meta, p Principal, target uuid.UUID) error {
	return s.adminPerson(ctx, p, target, func(q *sqlcdb.Queries) error {
		n, err := q.DeleteUserOIDCIdentities(ctx, target)
		if err != nil {
			return err
		}
		if n == 0 {
			return ErrNotFound
		}
		return s.audit(ctx, q, m, &p.UserID, "admin.user_sso_unlinked", "user", target.String(), nil)
	})
}

func (s *Service) signOutEverywhere(ctx context.Context, q *sqlcdb.Queries, m Meta, p Principal, target uuid.UUID, reason string) error {
	if err := q.RevokeAllUserSessions(ctx, target); err != nil {
		return err
	}
	if err := q.DeleteUserAuthCodes(ctx, target); err != nil {
		return err
	}
	revoked, err := q.RevokeUserAPITokens(ctx, target)
	if err != nil {
		return err
	}
	return s.audit(ctx, q, m, &p.UserID, "admin.user_signed_out", "user", target.String(), map[string]any{"reason": reason, "api_tokens": revoked})
}

func (s *Service) adminTx(ctx context.Context, p Principal, fn func(*sqlcdb.Queries) error) error {
	if err := s.adminCheck(ctx, p); err != nil {
		return err
	}
	if err := s.RequireRecentAuth(p); err != nil {
		return err
	}
	return s.tx(ctx, fn)
}

func (s *Service) adminPerson(ctx context.Context, p Principal, target uuid.UUID, fn func(*sqlcdb.Queries) error) error {
	return s.adminTx(ctx, p, func(q *sqlcdb.Queries) error {
		u, err := q.GetUser(ctx, target)
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && u.Kind != "person") {
			return ErrNotFound
		} else if err != nil {
			return err
		}
		return fn(q)
	})
}

// soleOwnerships returns the names of the live workspaces whose only active owner is user.
// It reads the user's own memberships (the own_memberships policy), then each workspace's
// owners in that workspace's scope, and leaves the transaction unscoped again.
func soleOwnerships(ctx context.Context, tx pgx.Tx, user uuid.UUID) ([]string, error) {
	if _, err := tx.Exec(ctx, `SELECT set_config('schoty.workspace_id', '', true), set_config('schoty.user_id', $1, true)`, user.String()); err != nil {
		return nil, err
	}
	rows, err := tx.Query(ctx, `SELECT workspace_id FROM workspace_memberships WHERE user_id = $1 AND role = 'owner' ORDER BY workspace_id`, user)
	if err != nil {
		return nil, err
	}
	owned, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
	if err != nil {
		return nil, err
	}
	var sole []string
	for _, ws := range owned {
		if _, err := tx.Exec(ctx, `SELECT set_config('schoty.workspace_id', $1, true)`, ws.String()); err != nil {
			return nil, err
		}
		// The workspace row serializes changes of its owners (ADR 0010): an owner leaving at this moment is seen here, and
		// one who leaves later sees this account disabled.
		if _, err := tx.Exec(ctx, `SELECT FROM workspaces WHERE id = $1 FOR UPDATE`, ws); err != nil {
			return nil, err
		}
		var name string
		err := tx.QueryRow(ctx, `SELECT w.name FROM workspaces w WHERE w.id = $1 AND w.deleted_at IS NULL AND NOT EXISTS (
			SELECT FROM workspace_memberships m JOIN users u ON u.id = m.user_id
			WHERE m.workspace_id = w.id AND m.user_id <> $2 AND m.role = 'owner' AND u.status = 'active')`, ws, user).Scan(&name)
		if errors.Is(err, pgx.ErrNoRows) {
			continue
		} else if err != nil {
			return nil, err
		}
		sole = append(sole, name)
	}
	_, err = tx.Exec(ctx, `SELECT set_config('schoty.workspace_id', '', true), set_config('schoty.user_id', '', true)`)
	return sole, err
}

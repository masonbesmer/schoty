package identity

import (
	"context"
	"errors"

	"schoty/internal/db/sqlcdb"
	"schoty/internal/tenancy"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

var (
	ErrInviteSignIn      = errors.New("identity: sign in to accept invitation")
	ErrInviteCredentials = errors.New("identity: supply account details only when signed out")
)

// inviteMeta is what the audit log keeps of the request, the API token that made it included.
func inviteMeta(m Meta, p Principal) tenancy.AuditMeta {
	meta := tenancy.AuditMeta{IP: m.IP, RequestID: m.RequestID}
	if p.TokenID != uuid.Nil {
		meta.TokenID = &p.TokenID
	}
	return meta
}

func (s *Service) CreateWorkspaceInvite(ctx context.Context, m Meta, p Principal, workspace uuid.UUID, email, role string) (tenancy.Invite, string, error) {
	if err := s.RequireRecentAuth(p); err != nil {
		return tenancy.Invite{}, "", err
	}
	if !s.inviteLimiter.Allow("issue:" + p.UserID.String()) {
		return tenancy.Invite{}, "", ErrRateLimited
	}
	_, normalized, err := newEmail(email)
	if err != nil {
		return tenancy.Invite{}, "", err
	}
	token, hash := NewSecret()
	invite, err := s.tenant.CreateWorkspaceInvite(ctx, sqlcdb.InsertWorkspaceInviteParams{
		WorkspaceID: workspace, TokenHash: hash, EmailNormalized: normalized, Role: role, CreatedBy: p.UserID, ExpiresAt: s.now().Add(InviteTTL),
	}, inviteMeta(m, p))
	if err != nil {
		return tenancy.Invite{}, "", err
	}
	return invite, token, nil
}

// RenewWorkspaceInvite issues a new token for an invitation nobody accepted yet; the old one stops working. It has the
// checks and the limit of issuing one.
func (s *Service) RenewWorkspaceInvite(ctx context.Context, m Meta, p Principal, workspace, invite uuid.UUID) (tenancy.Invite, string, error) {
	if err := s.RequireRecentAuth(p); err != nil {
		return tenancy.Invite{}, "", err
	}
	if !s.inviteLimiter.Allow("issue:" + p.UserID.String()) {
		return tenancy.Invite{}, "", ErrRateLimited
	}
	token, hash := NewSecret()
	renewed, err := s.tenant.RenewWorkspaceInvite(ctx, invite, sqlcdb.InsertWorkspaceInviteParams{
		WorkspaceID: workspace, TokenHash: hash, CreatedBy: p.UserID, ExpiresAt: s.now().Add(InviteTTL),
	}, inviteMeta(m, p))
	if err != nil {
		return tenancy.Invite{}, "", err
	}
	return renewed, token, nil
}

func (s *Service) RedeemWorkspaceInvite(ctx context.Context, m Meta, p *Principal, workspace uuid.UUID, token string, name, password *string) (SessionResult, string, error) {
	if !s.inviteLimiter.Allow("redeem:" + m.IP.String()) {
		return SessionResult{}, "", ErrRateLimited
	}
	if len(token) != 43 {
		return SessionResult{}, "", tenancy.ErrInvalidInvite
	}
	if p != nil {
		if err := s.RequireRecentAuth(*p); err != nil {
			return SessionResult{}, "", err
		}
		if name != nil || password != nil {
			return SessionResult{}, "", ErrInviteCredentials
		}
	}

	// A new account's password is hashed before the redemption transaction, so no Argon2
	// slot is awaited while it holds the workspace lock, and only for an open invitation.
	var hash string
	if p == nil && name != nil && password != nil && ValidatePassword(*password) == nil {
		if err := s.tenant.WorkspaceInviteOpen(ctx, workspace, HashSecret(token)); err != nil {
			return SessionResult{}, "", err
		}
		var err error
		if hash, err = hashPassword(ctx, *password); err != nil {
			return SessionResult{}, "", err
		}
	}

	var session SessionResult
	role, err := s.tenant.RedeemWorkspaceInvite(ctx, workspace, HashSecret(token), tenancy.AuditMeta{IP: m.IP, RequestID: m.RequestID},
		func(q *sqlcdb.Queries, email string) (uuid.UUID, error) {
			if p != nil {
				id, err := q.LockInvitedAccount(ctx, sqlcdb.LockInvitedAccountParams{ID: p.UserID, EmailNormalized: email})
				if errors.Is(err, pgx.ErrNoRows) {
					return uuid.Nil, tenancy.ErrInviteWrongAccount
				}
				return id, err
			}

			user, err := s.registerWorkspaceInvitee(ctx, q, email, name, password, hash)
			if err != nil {
				return uuid.Nil, err
			}
			session, err = s.newBrowserSession(ctx, q, user, "invite", false, m)
			return user.ID, err
		})
	if err != nil {
		return SessionResult{}, "", err
	}
	return session, role, nil
}

// registerWorkspaceInvitee creates the invited account; hash is password's hash, made before the
// transaction whenever password is valid.
func (s *Service) registerWorkspaceInvitee(ctx context.Context, q *sqlcdb.Queries, email string, name, password *string, hash string) (sqlcdb.User, error) {
	if _, err := q.GetUserByEmail(ctx, email); err == nil {
		return sqlcdb.User{}, ErrInviteSignIn
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return sqlcdb.User{}, err
	}
	if name == nil || password == nil {
		return sqlcdb.User{}, ErrInviteCredentials
	}
	display, err := personName(*name, "")
	if err != nil {
		return sqlcdb.User{}, err
	}
	if err := ValidatePassword(*password); err != nil {
		return sqlcdb.User{}, err
	}
	user, err := q.InsertUser(ctx, sqlcdb.InsertUserParams{Email: email, EmailNormalized: email, DisplayName: display, WebauthnHandle: randomHandle()})
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" && pgErr.ConstraintName == "users_email_normalized_key" {
		return sqlcdb.User{}, ErrInviteSignIn
	}
	if err != nil {
		return sqlcdb.User{}, err
	}
	return user, q.UpsertPassword(ctx, sqlcdb.UpsertPasswordParams{UserID: user.ID, Hash: hash})
}

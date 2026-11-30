package identity

import (
	"context"
	"errors"
	"strings"
	"unicode/utf8"

	"atlas/internal/db/sqlcdb"
	"atlas/internal/tenancy"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

var (
	ErrInviteSignIn      = errors.New("identity: sign in to accept invitation")
	ErrInviteCredentials = errors.New("identity: supply account details only when signed out")
)

func (s *Service) CreateOrganizationInvite(ctx context.Context, m Meta, p Principal, org uuid.UUID, email, role string) (tenancy.Invite, string, error) {
	if err := s.RequireRecentAuth(p); err != nil {
		return tenancy.Invite{}, "", err
	}
	if !s.inviteLimiter.Allow("issue:" + p.UserID.String()) {
		return tenancy.Invite{}, "", ErrRateLimited
	}
	_, normalized, err := NormalizeEmail(email)
	if err != nil {
		return tenancy.Invite{}, "", err
	}
	token, hash := NewSecret()
	invite, err := tenancy.New(s.pool).CreateOrganizationInvite(ctx, sqlcdb.InsertOrgInviteParams{
		OrgID: org, TokenHash: hash, EmailNormalized: normalized, Role: role, CreatedBy: p.UserID, ExpiresAt: s.now().Add(InviteTTL),
	}, tenancy.AuditMeta{IP: m.IP, RequestID: m.RequestID})
	if err != nil {
		return tenancy.Invite{}, "", err
	}
	return invite, token, nil
}

func (s *Service) RedeemOrganizationInvite(ctx context.Context, m Meta, p *Principal, org uuid.UUID, token string, name, password *string) (SessionResult, string, error) {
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

	var session SessionResult
	role, err := tenancy.New(s.pool).RedeemOrganizationInvite(ctx, org, HashSecret(token), tenancy.AuditMeta{IP: m.IP, RequestID: m.RequestID},
		func(q *sqlcdb.Queries, email string) (uuid.UUID, error) {
			if p != nil {
				id, err := q.LockInvitedAccount(ctx, sqlcdb.LockInvitedAccountParams{ID: p.UserID, EmailNormalized: email})
				if errors.Is(err, pgx.ErrNoRows) {
					return uuid.Nil, tenancy.ErrInvalidInvite
				}
				return id, err
			}

			user, err := s.registerOrgInvitee(ctx, q, email, name, password)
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

func (s *Service) registerOrgInvitee(ctx context.Context, q *sqlcdb.Queries, email string, name, password *string) (sqlcdb.User, error) {
	if _, err := q.GetUserByEmail(ctx, email); err == nil {
		return sqlcdb.User{}, ErrInviteSignIn
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return sqlcdb.User{}, err
	}
	if name == nil || password == nil {
		return sqlcdb.User{}, ErrInviteCredentials
	}
	display := strings.TrimSpace(*name)
	if display == "" || strings.ContainsRune(display, 0) || utf8.RuneCountInString(display) > 200 {
		return sqlcdb.User{}, ErrInvalidName
	}
	if err := ValidatePassword(*password); err != nil {
		return sqlcdb.User{}, err
	}
	hash, err := HashPassword(*password)
	if err != nil {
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

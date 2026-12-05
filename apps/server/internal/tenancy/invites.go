package tenancy

import (
	"context"
	"errors"

	"schoty/internal/access"
	"schoty/internal/db"
	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

var (
	ErrOpenInvite    = errors.New("tenancy: open invite already exists")
	ErrAlreadyMember = errors.New("tenancy: already a member")
	ErrInvalidInvite = errors.New("tenancy: invalid, expired, or used invite")
)

type Invite sqlcdb.InsertOrgInviteRow

type InvitePage struct {
	Items      []Invite
	NextCursor *string
}

func (s *Service) ListOrganizationInvites(ctx context.Context, actor, org uuid.UUID, cursor *string, limit int32) (InvitePage, error) {
	after, err := pageStart(cursor, limit)
	if err != nil {
		return InvitePage{}, err
	}
	var page InvitePage
	err = s.inManagedOrganization(ctx, actor, org, false, func(q *tenantTx, _ Organization) error {
		rows, err := q.ListOpenOrgInvites(ctx, sqlcdb.ListOpenOrgInvitesParams{OrgID: org, AfterID: after, PageSize: limit + 1})
		if err != nil {
			return err
		}
		if len(rows) > int(limit) {
			rows = rows[:limit]
			page.NextCursor = encodeCursor(rows[limit-1].ID)
		}
		page.Items = make([]Invite, len(rows))
		for i, row := range rows {
			page.Items[i] = Invite(row)
		}
		return nil
	})
	return page, err
}

func (s *Service) CreateOrganizationInvite(ctx context.Context, params sqlcdb.InsertOrgInviteParams, meta AuditMeta) (Invite, error) {
	var result Invite
	org, issuer := params.OrgID, params.CreatedBy
	err := s.inManagedOrganization(ctx, issuer, org, true, func(q *tenantTx, current Organization) error {
		role := access.OrgRole(params.Role)
		if role != access.Admin && role != access.Member && role != access.Guest {
			return ErrInvalidRole
		}
		if !current.policy().CanManageRole(role) {
			return ErrForbidden
		}
		member, err := q.IsOrgMemberByEmail(ctx, sqlcdb.IsOrgMemberByEmailParams{OrgID: org, EmailNormalized: params.EmailNormalized})
		if err != nil {
			return err
		}
		if member {
			return ErrAlreadyMember
		}
		if err := q.RetireExpiredOrgInvites(ctx, sqlcdb.RetireExpiredOrgInvitesParams{OrgID: org, EmailNormalized: params.EmailNormalized}); err != nil {
			return err
		}
		row, err := q.InsertOrgInvite(ctx, params)
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" && pgErr.ConstraintName == "org_invites_open_email_idx" {
			return ErrOpenInvite
		}
		if err != nil {
			return err
		}
		result = Invite(row)
		return record(ctx, q, issuer, meta, org, "organization.invite_created", "organization_invite", row.ID, 1)
	})
	return result, err
}

func (s *Service) RevokeOrganizationInvite(ctx context.Context, actor, org, invite uuid.UUID, meta AuditMeta) error {
	return s.inManagedOrganization(ctx, actor, org, true, func(q *tenantTx, current Organization) error {
		role, err := q.GetOpenOrgInviteByID(ctx, sqlcdb.GetOpenOrgInviteByIDParams{OrgID: org, ID: invite})
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if !current.policy().CanManageRole(access.OrgRole(role)) {
			return ErrForbidden
		}
		count, err := q.RevokeOrgInvite(ctx, sqlcdb.RevokeOrgInviteParams{OrgID: org, ID: invite})
		if err != nil {
			return err
		}
		if count == 0 {
			return ErrNotFound
		}
		return record(ctx, q, actor, meta, org, "organization.invite_revoked", "organization_invite", invite, 2)
	})
}

// OrganizationInviteOpen reports ErrInvalidInvite unless hash names an open invitation of org.
// A pre-check only (the redemption checks again under the organization lock): it lets the
// caller refuse a guessed token before hashing a password (V9 finding ID-2).
func (s *Service) OrganizationInviteOpen(ctx context.Context, org uuid.UUID, hash []byte) error {
	if org == uuid.Nil {
		return ErrInvalidInvite
	}
	return db.InOrgTx(ctx, s.pool, org, func(tx pgx.Tx) error {
		_, err := s.tenantTx(tx).GetOpenOrgInviteByHash(ctx, sqlcdb.GetOpenOrgInviteByHashParams{OrgID: org, TokenHash: hash})
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrInvalidInvite
		}
		return err
	})
}

// RedeemOrganizationInvite validates the org and inviter, then applies the identity and
// membership changes together. resolve verifies the recipient or creates the invited account.
func (s *Service) RedeemOrganizationInvite(ctx context.Context, org uuid.UUID, hash []byte, meta AuditMeta, resolve func(*sqlcdb.Queries, string) (uuid.UUID, error)) (string, error) {
	if org == uuid.Nil {
		return "", ErrInvalidInvite
	}
	var role string
	err := db.InOrgTx(ctx, s.pool, org, func(tx pgx.Tx) error {
		q := s.tenantTx(tx)
		params := sqlcdb.GetOpenOrgInviteByHashParams{OrgID: org, TokenHash: hash}
		// Require a matching secret before locking an organization on behalf of an anonymous caller.
		if _, err := q.GetOpenOrgInviteByHash(ctx, params); errors.Is(err, pgx.ErrNoRows) {
			return ErrInvalidInvite
		} else if err != nil {
			return err
		}
		if _, err := q.LockOrganization(ctx, org); err != nil {
			return err
		}
		invite, err := q.GetOpenOrgInviteByHash(ctx, params)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrInvalidInvite
		}
		if err != nil {
			return err
		}
		issuer, err := managedOrganization(ctx, q, invite.CreatedBy, org)
		if errors.Is(err, ErrNotFound) || errors.Is(err, ErrForbidden) {
			return ErrInvalidInvite
		}
		if err != nil {
			return err
		}
		if !issuer.policy().CanManageRole(access.OrgRole(invite.Role)) {
			return ErrInvalidInvite
		}
		member, err := q.IsOrgMemberByEmail(ctx, sqlcdb.IsOrgMemberByEmailParams{OrgID: org, EmailNormalized: invite.EmailNormalized})
		if err != nil {
			return err
		}
		if member {
			return ErrInvalidInvite
		}
		user, err := resolve(q.Queries, invite.EmailNormalized)
		if err != nil {
			return err
		}
		count, err := q.CompleteOrgInvite(ctx, sqlcdb.CompleteOrgInviteParams{OrgID: org, ID: invite.ID, RedeemedUserID: &user})
		if err != nil {
			return err
		}
		if count == 0 {
			return ErrInvalidInvite
		}
		if err := q.CreateOrgMembership(ctx, sqlcdb.CreateOrgMembershipParams{OrgID: org, UserID: user, Role: invite.Role}); err != nil {
			return err
		}
		if err := record(ctx, q, user, meta, org, "organization.invite_redeemed", "organization_invite", invite.ID, 2); err != nil {
			return err
		}
		role = invite.Role
		_, err = recordMembershipChange(ctx, q, user, meta, org, user, "organization.member_added")
		return err
	})
	return role, err
}

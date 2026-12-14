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

type Invite sqlcdb.InsertWorkspaceInviteRow

type InvitePage struct {
	Items      []Invite
	NextCursor *string
}

func (s *Service) ListWorkspaceInvites(ctx context.Context, actor, workspace uuid.UUID, cursor *string, limit int32) (InvitePage, error) {
	after, err := pageStart(cursor, limit)
	if err != nil {
		return InvitePage{}, err
	}
	var page InvitePage
	err = s.inManagedWorkspace(ctx, actor, workspace, false, func(q *tenantTx, _ Workspace) error {
		rows, err := q.ListOpenWorkspaceInvites(ctx, sqlcdb.ListOpenWorkspaceInvitesParams{WorkspaceID: workspace, AfterID: after, PageSize: limit + 1})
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

func (s *Service) CreateWorkspaceInvite(ctx context.Context, params sqlcdb.InsertWorkspaceInviteParams, meta AuditMeta) (Invite, error) {
	var result Invite
	workspace, issuer := params.WorkspaceID, params.CreatedBy
	err := s.inManagedWorkspace(ctx, issuer, workspace, true, func(q *tenantTx, current Workspace) error {
		role := access.WorkspaceRole(params.Role)
		if role != access.Admin && role != access.Member && role != access.Guest {
			return ErrInvalidRole
		}
		if !current.policy().CanManageRole(role) {
			return ErrForbidden
		}
		member, err := q.IsWorkspaceMemberByEmail(ctx, sqlcdb.IsWorkspaceMemberByEmailParams{WorkspaceID: workspace, EmailNormalized: params.EmailNormalized})
		if err != nil {
			return err
		}
		if member {
			return ErrAlreadyMember
		}
		if err := q.RetireExpiredWorkspaceInvites(ctx, sqlcdb.RetireExpiredWorkspaceInvitesParams{WorkspaceID: workspace, EmailNormalized: params.EmailNormalized}); err != nil {
			return err
		}
		row, err := q.InsertWorkspaceInvite(ctx, params)
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" && pgErr.ConstraintName == "workspace_invites_open_email_idx" {
			return ErrOpenInvite
		}
		if err != nil {
			return err
		}
		result = Invite(row)
		return record(ctx, q, issuer, meta, workspace, "workspace.invite_created", "workspace_invite", row.ID, 1)
	})
	return result, err
}

func (s *Service) RevokeWorkspaceInvite(ctx context.Context, actor, workspace, invite uuid.UUID, meta AuditMeta) error {
	return s.inManagedWorkspace(ctx, actor, workspace, true, func(q *tenantTx, current Workspace) error {
		role, err := q.GetOpenWorkspaceInviteByID(ctx, sqlcdb.GetOpenWorkspaceInviteByIDParams{WorkspaceID: workspace, ID: invite})
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if !current.policy().CanManageRole(access.WorkspaceRole(role)) {
			return ErrForbidden
		}
		count, err := q.RevokeWorkspaceInvite(ctx, sqlcdb.RevokeWorkspaceInviteParams{WorkspaceID: workspace, ID: invite})
		if err != nil {
			return err
		}
		if count == 0 {
			return ErrNotFound
		}
		return record(ctx, q, actor, meta, workspace, "workspace.invite_revoked", "workspace_invite", invite, 2)
	})
}

// WorkspaceInviteOpen reports ErrInvalidInvite unless hash names an open invitation of workspace.
// A pre-check only (the redemption checks again under the workspace lock): it lets the
// caller refuse a guessed token before hashing a password (V9 finding ID-2).
func (s *Service) WorkspaceInviteOpen(ctx context.Context, workspace uuid.UUID, hash []byte) error {
	if workspace == uuid.Nil {
		return ErrInvalidInvite
	}
	return db.InWorkspaceTx(ctx, s.pool, workspace, func(tx pgx.Tx) error {
		_, err := s.tenantTx(tx).GetOpenWorkspaceInviteByHash(ctx, sqlcdb.GetOpenWorkspaceInviteByHashParams{WorkspaceID: workspace, TokenHash: hash})
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrInvalidInvite
		}
		return err
	})
}

// RedeemWorkspaceInvite validates the workspace and inviter, then applies the identity and
// membership changes together. resolve verifies the recipient or creates the invited account.
func (s *Service) RedeemWorkspaceInvite(ctx context.Context, workspace uuid.UUID, hash []byte, meta AuditMeta, resolve func(*sqlcdb.Queries, string) (uuid.UUID, error)) (string, error) {
	if workspace == uuid.Nil {
		return "", ErrInvalidInvite
	}
	var role string
	err := db.InWorkspaceTx(ctx, s.pool, workspace, func(tx pgx.Tx) error {
		q := s.tenantTx(tx)
		params := sqlcdb.GetOpenWorkspaceInviteByHashParams{WorkspaceID: workspace, TokenHash: hash}
		// Require a matching secret before locking a workspace on behalf of an anonymous caller.
		if _, err := q.GetOpenWorkspaceInviteByHash(ctx, params); errors.Is(err, pgx.ErrNoRows) {
			return ErrInvalidInvite
		} else if err != nil {
			return err
		}
		if _, err := q.LockWorkspace(ctx, workspace); err != nil {
			return err
		}
		invite, err := q.GetOpenWorkspaceInviteByHash(ctx, params)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrInvalidInvite
		}
		if err != nil {
			return err
		}
		issuer, err := managedWorkspace(ctx, q, invite.CreatedBy, workspace)
		if errors.Is(err, ErrNotFound) || errors.Is(err, ErrForbidden) {
			return ErrInvalidInvite
		}
		if err != nil {
			return err
		}
		if !issuer.policy().CanManageRole(access.WorkspaceRole(invite.Role)) {
			return ErrInvalidInvite
		}
		member, err := q.IsWorkspaceMemberByEmail(ctx, sqlcdb.IsWorkspaceMemberByEmailParams{WorkspaceID: workspace, EmailNormalized: invite.EmailNormalized})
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
		count, err := q.CompleteWorkspaceInvite(ctx, sqlcdb.CompleteWorkspaceInviteParams{WorkspaceID: workspace, ID: invite.ID, RedeemedUserID: &user})
		if err != nil {
			return err
		}
		if count == 0 {
			return ErrInvalidInvite
		}
		if err := q.CreateWorkspaceMembership(ctx, sqlcdb.CreateWorkspaceMembershipParams{WorkspaceID: workspace, UserID: user, Role: invite.Role}); err != nil {
			return err
		}
		if err := record(ctx, q, user, meta, workspace, "workspace.invite_redeemed", "workspace_invite", invite.ID, 2); err != nil {
			return err
		}
		role = invite.Role
		_, err = recordMembershipChange(ctx, q, user, meta, workspace, user, "workspace.member_added", nil)
		return err
	})
	return role, err
}

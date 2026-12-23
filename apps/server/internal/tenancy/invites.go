package tenancy

import (
	"context"
	"errors"
	"maps"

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
	// ErrInviteWrongAccount: the token is good, but for another address than the signed-in account's.
	ErrInviteWrongAccount = errors.New("tenancy: invite for another account")
)

type Invite sqlcdb.InsertWorkspaceInviteRow

type InvitePage struct {
	Items      []Invite
	NextCursor *string
}

// ListWorkspaceInvites pages the invitations nobody accepted or revoked, expired ones included.
func (s *Service) ListWorkspaceInvites(ctx context.Context, actor, workspace uuid.UUID, cursor *string, limit int32) (InvitePage, error) {
	after, err := pageStart(cursor, limit)
	if err != nil {
		return InvitePage{}, err
	}
	var page InvitePage
	err = s.inManagedWorkspace(ctx, actor, workspace, false, func(q *tenantTx, _ Workspace) error {
		rows, err := q.ListWorkspaceInvites(ctx, sqlcdb.ListWorkspaceInvitesParams{WorkspaceID: workspace, AfterID: after, PageSize: limit + 1})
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
		var err error
		result, err = insertInvite(ctx, q, params, meta, nil)
		return err
	})
	return result, err
}

// insertInvite adds an invitation its issuer may send; details go into the audit row with the role.
func insertInvite(ctx context.Context, q *tenantTx, params sqlcdb.InsertWorkspaceInviteParams, meta AuditMeta, details map[string]any) (Invite, error) {
	workspace := params.WorkspaceID
	member, err := q.IsWorkspaceMemberByEmail(ctx, sqlcdb.IsWorkspaceMemberByEmailParams{WorkspaceID: workspace, EmailNormalized: params.EmailNormalized})
	if err != nil {
		return Invite{}, err
	}
	if member {
		return Invite{}, ErrAlreadyMember
	}
	if err := q.RetireExpiredWorkspaceInvites(ctx, sqlcdb.RetireExpiredWorkspaceInvitesParams{WorkspaceID: workspace, EmailNormalized: params.EmailNormalized}); err != nil {
		return Invite{}, err
	}
	row, err := q.InsertWorkspaceInvite(ctx, params)
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" && pgErr.ConstraintName == "workspace_invites_open_email_idx" {
		return Invite{}, ErrOpenInvite
	}
	if err != nil {
		return Invite{}, err
	}
	all := map[string]any{"role": row.Role}
	maps.Copy(all, details)
	return Invite(row), recordDetails(ctx, q, params.CreatedBy, meta, workspace, "workspace.invite_created", "workspace_invite", row.ID, new(int64(1)), all)
}

// RenewWorkspaceInvite replaces an open or expired invitation by one for the same address and role, issued by
// params.CreatedBy: the old token stops working (ADR 0180). params names neither address nor role.
func (s *Service) RenewWorkspaceInvite(ctx context.Context, invite uuid.UUID, params sqlcdb.InsertWorkspaceInviteParams, meta AuditMeta) (Invite, error) {
	var result Invite
	workspace, issuer := params.WorkspaceID, params.CreatedBy
	err := s.inManagedWorkspace(ctx, issuer, workspace, true, func(q *tenantTx, current Workspace) error {
		old, err := manageableInvite(ctx, q, current, workspace, invite)
		if err != nil {
			return err
		}
		if err := revokeInvite(ctx, q, issuer, meta, workspace, invite, old.Role, "renewed"); err != nil {
			return err
		}
		params.EmailNormalized, params.Role = old.EmailNormalized, old.Role
		result, err = insertInvite(ctx, q, params, meta, map[string]any{"replaces": invite})
		return err
	})
	return result, err
}

// manageableInvite is an invitation nobody accepted or revoked, if the caller has authority over its role.
func manageableInvite(ctx context.Context, q *tenantTx, current Workspace, workspace, invite uuid.UUID) (sqlcdb.GetWorkspaceInviteByIDRow, error) {
	row, err := q.GetWorkspaceInviteByID(ctx, sqlcdb.GetWorkspaceInviteByIDParams{WorkspaceID: workspace, ID: invite})
	if errors.Is(err, pgx.ErrNoRows) {
		return row, ErrNotFound
	}
	if err == nil && !current.policy().CanManageRole(access.WorkspaceRole(row.Role)) {
		err = ErrForbidden
	}
	return row, err
}

func revokeInvite(ctx context.Context, q *tenantTx, actor uuid.UUID, meta AuditMeta, workspace, invite uuid.UUID, role, reason string) error {
	count, err := q.RevokeWorkspaceInvite(ctx, sqlcdb.RevokeWorkspaceInviteParams{WorkspaceID: workspace, ID: invite})
	if err != nil {
		return err
	}
	if count == 0 {
		return ErrNotFound
	}
	return recordInviteRevoked(ctx, q, actor, meta, workspace, invite, role, reason)
}

// recordInviteRevoked records one revoked invitation; reason is empty when somebody just revoked it.
func recordInviteRevoked(ctx context.Context, q *tenantTx, actor uuid.UUID, meta AuditMeta, workspace, invite uuid.UUID, role, reason string) error {
	details := map[string]any{"role": role}
	if reason != "" {
		details["reason"] = reason
	}
	return recordDetails(ctx, q, actor, meta, workspace, "workspace.invite_revoked", "workspace_invite", invite, new(int64(2)), details)
}

// revokeInvitesBeyond revokes the invitations user sent that somebody with role next (nil: no longer a member) could
// not send (ADR 0010, amended by ADR 0180), and records each.
func revokeInvitesBeyond(ctx context.Context, q *tenantTx, actor uuid.UUID, meta AuditMeta, workspace, user uuid.UUID, next *access.WorkspaceRole) error {
	roles, reason := []string{}, "issuer_removed"
	if next != nil {
		reason = "issuer_role_changed"
	}
	for _, role := range []access.WorkspaceRole{access.Admin, access.Member, access.Guest} {
		if next == nil || !(access.Workspace{Active: true, Role: *next}).CanManageRole(role) {
			roles = append(roles, string(role))
		}
	}
	revoked, err := q.RevokeWorkspaceInvitesByIssuer(ctx, sqlcdb.RevokeWorkspaceInvitesByIssuerParams{WorkspaceID: workspace, CreatedBy: user, Roles: roles})
	for _, invite := range revoked {
		if err == nil {
			err = recordInviteRevoked(ctx, q, actor, meta, workspace, invite.ID, invite.Role, reason)
		}
	}
	return err
}

func (s *Service) RevokeWorkspaceInvite(ctx context.Context, actor, workspace, invite uuid.UUID, meta AuditMeta) error {
	return s.inManagedWorkspace(ctx, actor, workspace, true, func(q *tenantTx, current Workspace) error {
		row, err := manageableInvite(ctx, q, current, workspace, invite)
		if err != nil {
			return err
		}
		return revokeInvite(ctx, q, actor, meta, workspace, invite, row.Role, "")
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
		role = invite.Role
		details := map[string]any{"role": role}
		if err := recordDetails(ctx, q, user, meta, workspace, "workspace.invite_redeemed", "workspace_invite", invite.ID, new(int64(2)), details); err != nil {
			return err
		}
		_, err = recordMembershipChange(ctx, q, user, meta, workspace, user, "workspace.member_added", details)
		return err
	})
	return role, err
}

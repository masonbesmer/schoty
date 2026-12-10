package tenancy

import (
	"context"
	"errors"

	"schoty/internal/access"
	"schoty/internal/api"
	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

var (
	ErrInvalidRole = errors.New("tenancy: invalid workspace role")
	ErrLastOwner   = errors.New("tenancy: at least one active owner required")
)

type Member sqlcdb.GetWorkspaceMemberRow

type MemberPage struct {
	Items      []Member
	NextCursor *string
	Version    int64
}

func (s *Service) ListWorkspaceMembers(ctx context.Context, user, workspace uuid.UUID, cursor *string, limit int32) (MemberPage, error) {
	after, err := pageStart(cursor, limit)
	if err != nil {
		return MemberPage{}, err
	}
	var page MemberPage
	err = s.inManagedWorkspace(ctx, user, workspace, false, func(q *tenantTx, current Workspace) error {
		rows, err := q.ListWorkspaceMembers(ctx, sqlcdb.ListWorkspaceMembersParams{WorkspaceID: workspace, AfterID: after, PageSize: limit + 1})
		if err != nil {
			return err
		}
		page.Version = current.Version
		if len(rows) > int(limit) {
			rows = rows[:limit]
			page.NextCursor = encodeCursor(rows[limit-1].UserID)
		}
		page.Items = make([]Member, len(rows))
		for i, row := range rows {
			page.Items[i] = Member(row)
		}
		return nil
	})
	return page, err
}

func (s *Service) UpdateWorkspaceMember(ctx context.Context, actor, workspace, user uuid.UUID, meta AuditMeta, role access.WorkspaceRole, ifMatch *string) (Member, int64, error) {
	if !(access.Workspace{Active: true, Role: role}).CanRead() {
		return Member{}, 0, ErrInvalidRole
	}
	return s.changeWorkspaceMember(ctx, actor, workspace, user, meta, &role, ifMatch)
}

func (s *Service) RemoveWorkspaceMember(ctx context.Context, actor, workspace, user uuid.UUID, meta AuditMeta, ifMatch *string) (int64, error) {
	_, version, err := s.changeWorkspaceMember(ctx, actor, workspace, user, meta, nil, ifMatch)
	return version, err
}

func (s *Service) changeWorkspaceMember(ctx context.Context, actor, workspace, user uuid.UUID, meta AuditMeta, next *access.WorkspaceRole, ifMatch *string) (Member, int64, error) {
	var member Member
	var version int64
	// Any member may leave (remove their own membership); the last-owner rule still applies.
	leaving := next == nil && actor == user
	authorize := managedWorkspace
	if leaving {
		authorize = getWorkspace
	}
	err := s.inWorkspace(ctx, actor, workspace, true, authorize, func(q *tenantTx, current Workspace) error {
		target, err := q.GetWorkspaceMember(ctx, sqlcdb.GetWorkspaceMemberParams{WorkspaceID: workspace, UserID: user})
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if target.Kind == "service" {
			// A service identity keeps its member role; disable it instead. A service user
			// without an identity here (an older import) may only be removed.
			var identity bool
			if err := q.tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM service_identities WHERE workspace_id = $1 AND user_id = $2)`, workspace, user).Scan(&identity); err != nil {
				return err
			}
			if identity || next != nil {
				return ErrForbidden
			}
		}
		old := access.WorkspaceRole(target.Role)
		if !leaving && (!current.policy().CanManageRole(old) || next != nil && !current.policy().CanManageRole(*next)) {
			return ErrForbidden
		}
		if err := checkVersion(ifMatch, current.Version); err != nil {
			return err
		}
		if next != nil && old == *next {
			member, version = Member(target), current.Version
			return nil
		}
		if old == access.Owner {
			other, err := q.HasOtherActiveOwner(ctx, sqlcdb.HasOtherActiveOwnerParams{WorkspaceID: workspace, UserID: user})
			if err != nil {
				return err
			}
			if !other {
				return ErrLastOwner
			}
		}
		if next != nil && *next == access.Owner && !target.Active {
			return ErrForbidden
		}
		if old == access.Owner || old == access.Admin && (next == nil || *next != access.Owner) {
			if err := q.RevokeWorkspaceInvitesByIssuer(ctx, sqlcdb.RevokeWorkspaceInvitesByIssuerParams{WorkspaceID: workspace, CreatedBy: user}); err != nil {
				return err
			}
		}

		// Invalidate the resource tags before membership cascades or guest cleanup remove rows.
		if next == nil || *next == access.Guest {
			if err := q.BumpTeamsForRemovedWorkspaceMember(ctx, sqlcdb.BumpTeamsForRemovedWorkspaceMemberParams{WorkspaceID: workspace, UserID: user}); err != nil {
				return err
			}
			if err := q.BumpProjectsForRemovedWorkspaceGrants(ctx, sqlcdb.BumpProjectsForRemovedWorkspaceGrantsParams{
				WorkspaceID: workspace, UserID: &user, ElevatedOnly: next != nil,
			}); err != nil {
				return err
			}
		}
		action := "workspace.member_removed"
		if next == nil {
			if err := q.DeleteWorkspaceMember(ctx, sqlcdb.DeleteWorkspaceMemberParams{WorkspaceID: workspace, UserID: user}); err != nil {
				return err
			}
		} else {
			if err := setMemberRole(ctx, q, workspace, user, *next); err != nil {
				return err
			}
			target.Role = string(*next)
			action = "workspace.member_role_changed"
		}
		member = Member(target)
		version, err = recordMembershipChange(ctx, q, actor, meta, workspace, user, action)
		return err
	})
	return member, version, err
}

func setMemberRole(ctx context.Context, q *tenantTx, workspace, user uuid.UUID, role access.WorkspaceRole) error {
	if role == access.Guest {
		if err := q.DeleteWorkspaceMemberTeamMemberships(ctx, sqlcdb.DeleteWorkspaceMemberTeamMembershipsParams{WorkspaceID: workspace, UserID: user}); err != nil {
			return err
		}
		if err := q.DeleteWorkspaceMemberElevatedProjectGrants(ctx, sqlcdb.DeleteWorkspaceMemberElevatedProjectGrantsParams{WorkspaceID: workspace, UserID: &user}); err != nil {
			return err
		}
	}
	return q.UpdateWorkspaceMemberRole(ctx, sqlcdb.UpdateWorkspaceMemberRoleParams{WorkspaceID: workspace, UserID: user, Role: string(role)})
}

func recordMembershipChange(ctx context.Context, q *tenantTx, actor uuid.UUID, meta AuditMeta, workspace, user uuid.UUID, action string) (int64, error) {
	version, err := q.BumpWorkspaceVersion(ctx, workspace)
	if err != nil {
		return 0, err
	}
	return version, record(ctx, q, actor, meta, workspace, action, "workspace_membership", user, version)
}

// ListAssignableUsers lists the people who may be assigned issues of a readable project,
// in id order. Below contributor (every guest included) the caller sees at most themselves.
func (s *Service) ListAssignableUsers(ctx context.Context, actor, workspace, project uuid.UUID, cursor *string, limit int32) (api.AssignableUserPage, error) {
	page := api.AssignableUserPage{Items: []api.AssignableUser{}}
	after, err := pageStart(cursor, limit)
	if err != nil {
		return page, err
	}
	err = s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, current Workspace) error {
		p, err := getProject(ctx, q, actor, workspace, project, current.policy())
		if err != nil {
			return err
		}
		m := issueMutation{q: q, workspace: workspace, actor: actor, policy: current.policy()}
		var only []uuid.UUID
		if role := p.Policy.EffectiveRole(); role != access.Manager && role != access.Contributor {
			only = []uuid.UUID{actor}
		}
		items, more, err := m.assignees(ctx, project, after, only, int(limit))
		if items != nil {
			page.Items = items
		}
		if more {
			page.NextCursor = encodeCursor(items[len(items)-1].Id)
		}
		return err
	})
	return page, err
}

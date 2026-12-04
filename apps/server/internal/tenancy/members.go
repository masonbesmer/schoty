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
	ErrInvalidRole = errors.New("tenancy: invalid organization role")
	ErrLastOwner   = errors.New("tenancy: at least one active owner required")
)

type Member sqlcdb.GetOrgMemberRow

type MemberPage struct {
	Items      []Member
	NextCursor *string
	Version    int64
}

func (s *Service) ListOrganizationMembers(ctx context.Context, user, org uuid.UUID, cursor *string, limit int32) (MemberPage, error) {
	after, err := pageStart(cursor, limit)
	if err != nil {
		return MemberPage{}, err
	}
	var page MemberPage
	err = s.inManagedOrganization(ctx, user, org, false, func(q *tenantTx, current Organization) error {
		rows, err := q.ListOrgMembers(ctx, sqlcdb.ListOrgMembersParams{OrgID: org, AfterID: after, PageSize: limit + 1})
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

func (s *Service) UpdateOrganizationMember(ctx context.Context, actor, org, user uuid.UUID, meta AuditMeta, role access.OrgRole, ifMatch *string) (Member, int64, error) {
	if !(access.Organization{Active: true, Role: role}).CanRead() {
		return Member{}, 0, ErrInvalidRole
	}
	return s.changeOrganizationMember(ctx, actor, org, user, meta, &role, ifMatch)
}

func (s *Service) RemoveOrganizationMember(ctx context.Context, actor, org, user uuid.UUID, meta AuditMeta, ifMatch *string) (int64, error) {
	_, version, err := s.changeOrganizationMember(ctx, actor, org, user, meta, nil, ifMatch)
	return version, err
}

func (s *Service) changeOrganizationMember(ctx context.Context, actor, org, user uuid.UUID, meta AuditMeta, next *access.OrgRole, ifMatch *string) (Member, int64, error) {
	var member Member
	var version int64
	// Any member may leave (remove their own membership); the last-owner rule still applies.
	leaving := next == nil && actor == user
	authorize := managedOrganization
	if leaving {
		authorize = getOrganization
	}
	err := s.inOrganization(ctx, actor, org, true, authorize, func(q *tenantTx, current Organization) error {
		target, err := q.GetOrgMember(ctx, sqlcdb.GetOrgMemberParams{OrgID: org, UserID: user})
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
			if err := q.tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM service_identities WHERE org_id = $1 AND user_id = $2)`, org, user).Scan(&identity); err != nil {
				return err
			}
			if identity || next != nil {
				return ErrForbidden
			}
		}
		old := access.OrgRole(target.Role)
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
			other, err := q.HasOtherActiveOwner(ctx, sqlcdb.HasOtherActiveOwnerParams{OrgID: org, UserID: user})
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
			if err := q.RevokeOrgInvitesByIssuer(ctx, sqlcdb.RevokeOrgInvitesByIssuerParams{OrgID: org, CreatedBy: user}); err != nil {
				return err
			}
		}

		// Invalidate the resource tags before membership cascades or guest cleanup remove rows.
		if next == nil || *next == access.Guest {
			if err := q.BumpTeamsForRemovedOrgMember(ctx, sqlcdb.BumpTeamsForRemovedOrgMemberParams{OrgID: org, UserID: user}); err != nil {
				return err
			}
			if err := q.BumpProjectsForRemovedOrgGrants(ctx, sqlcdb.BumpProjectsForRemovedOrgGrantsParams{
				OrgID: org, UserID: &user, ElevatedOnly: next != nil,
			}); err != nil {
				return err
			}
		}
		action := "organization.member_removed"
		if next == nil {
			if err := q.DeleteOrgMember(ctx, sqlcdb.DeleteOrgMemberParams{OrgID: org, UserID: user}); err != nil {
				return err
			}
		} else {
			if err := setMemberRole(ctx, q, org, user, *next); err != nil {
				return err
			}
			target.Role = string(*next)
			action = "organization.member_role_changed"
		}
		member = Member(target)
		version, err = recordMembershipChange(ctx, q, actor, meta, org, user, action)
		return err
	})
	return member, version, err
}

func setMemberRole(ctx context.Context, q *tenantTx, org, user uuid.UUID, role access.OrgRole) error {
	if role == access.Guest {
		if err := q.DeleteOrgMemberTeamMemberships(ctx, sqlcdb.DeleteOrgMemberTeamMembershipsParams{OrgID: org, UserID: user}); err != nil {
			return err
		}
		if err := q.DeleteOrgMemberElevatedProjectGrants(ctx, sqlcdb.DeleteOrgMemberElevatedProjectGrantsParams{OrgID: org, UserID: &user}); err != nil {
			return err
		}
	}
	return q.UpdateOrgMemberRole(ctx, sqlcdb.UpdateOrgMemberRoleParams{OrgID: org, UserID: user, Role: string(role)})
}

func recordMembershipChange(ctx context.Context, q *tenantTx, actor uuid.UUID, meta AuditMeta, org, user uuid.UUID, action string) (int64, error) {
	version, err := q.BumpOrganizationVersion(ctx, org)
	if err != nil {
		return 0, err
	}
	return version, record(ctx, q, actor, meta, org, action, "organization_membership", user, version)
}

// ListAssignableUsers lists the people who may be assigned issues of a readable project,
// in id order. Below contributor (every guest included) the caller sees at most themselves.
func (s *Service) ListAssignableUsers(ctx context.Context, actor, org, project uuid.UUID, cursor *string, limit int32) (api.AssignableUserPage, error) {
	page := api.AssignableUserPage{Items: []api.AssignableUser{}}
	after, err := pageStart(cursor, limit)
	if err != nil {
		return page, err
	}
	err = s.inOrganization(ctx, actor, org, false, getOrganization, func(q *tenantTx, current Organization) error {
		p, err := getProject(ctx, q, actor, org, project, current.policy())
		if err != nil {
			return err
		}
		m := issueMutation{q: q, org: org, actor: actor, policy: current.policy()}
		if role := p.Policy.EffectiveRole(); role != access.Manager && role != access.Contributor {
			self, err := q.GetOrgMember(ctx, sqlcdb.GetOrgMemberParams{OrgID: org, UserID: actor})
			if err != nil {
				return err
			}
			if ok, err := m.assignable(ctx, project, self); ok {
				page.Items = append(page.Items, api.AssignableUser{Id: actor, DisplayName: self.DisplayName})
			} else if err != nil {
				return err
			}
			return nil
		}
		for {
			rows, err := q.ListOrgMembers(ctx, sqlcdb.ListOrgMembersParams{OrgID: org, AfterID: after, PageSize: 100})
			if err != nil {
				return err
			}
			for _, row := range rows {
				ok, err := m.assignable(ctx, project, sqlcdb.GetOrgMemberRow(row))
				if err != nil {
					return err
				}
				if !ok {
					continue
				}
				if len(page.Items) == int(limit) {
					page.NextCursor = encodeCursor(page.Items[limit-1].Id)
					return nil
				}
				page.Items = append(page.Items, api.AssignableUser{Id: row.UserID, DisplayName: row.DisplayName})
			}
			if len(rows) < 100 {
				return nil
			}
			after = rows[len(rows)-1].UserID
		}
	})
	return page, err
}

package tenancy

import (
	"cmp"
	"context"
	"errors"

	"schoty/internal/access"
	"schoty/internal/db/sqlcdb"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

type TeamPage struct {
	Items      []sqlcdb.Team
	NextCursor *string
}

type TeamMember sqlcdb.ListTeamMembersRow

type TeamMemberPage struct {
	Items      []TeamMember
	NextCursor *string
	Version    int64
}

func (s *Service) ListTeams(ctx context.Context, user, org uuid.UUID, cursor *string, limit int32) (TeamPage, error) {
	after, err := pageStart(cursor, limit)
	if err != nil {
		return TeamPage{}, err
	}
	var result TeamPage
	err = s.inOrganization(ctx, user, org, false, getOrganization, func(q *tenantTx, current Organization) error {
		if !(access.Team{Organization: current.policy()}).CanRead() {
			return nil
		}
		rows, err := q.ListTeams(ctx, sqlcdb.ListTeamsParams{OrgID: org, AfterID: after, PageSize: limit + 1})
		if err != nil {
			return err
		}
		if len(rows) > int(limit) {
			rows = rows[:limit]
			result.NextCursor = encodeCursor(rows[limit-1].ID)
		}
		result.Items = rows
		return nil
	})
	return result, err
}

func (s *Service) CreateTeam(ctx context.Context, user, org uuid.UUID, meta AuditMeta, slug, name string) (sqlcdb.Team, error) {
	var result sqlcdb.Team
	err := s.inManagedOrganization(ctx, user, org, true, func(q *tenantTx, _ Organization) error {
		if !slugPattern.MatchString(slug) {
			return ErrInvalidSlug
		}
		name, err := normalizeName(name)
		if err != nil {
			return err
		}
		result, err = q.CreateTeam(ctx, sqlcdb.CreateTeamParams{OrgID: org, Slug: slug, Name: name})
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" && pgErr.ConstraintName == "teams_org_id_slug_key" {
			return ErrSlugTaken
		}
		if err != nil {
			return err
		}
		return record(ctx, q, user, meta, org, "team.created", "team", result.ID, result.Version)
	})
	return result, err
}

func (s *Service) GetTeam(ctx context.Context, user, org, team uuid.UUID) (sqlcdb.Team, error) {
	var result sqlcdb.Team
	err := s.inTeam(ctx, user, org, team, false, func(_ *tenantTx, row sqlcdb.Team, _ access.Team) error {
		result = row
		return nil
	})
	return result, err
}

func (s *Service) UpdateTeam(ctx context.Context, user, org, team uuid.UUID, meta AuditMeta, name string, tag *string) (sqlcdb.Team, error) {
	var result sqlcdb.Team
	err := s.inTeam(ctx, user, org, team, true, func(q *tenantTx, row sqlcdb.Team, policy access.Team) error {
		if !policy.CanAdminister() {
			return ErrForbidden
		}
		if err := checkVersion(tag, row.Version); err != nil {
			return err
		}
		name, err := normalizeName(name)
		if err != nil {
			return err
		}
		if name == row.Name {
			result = row
			return nil
		}
		result, err = q.UpdateTeamName(ctx, sqlcdb.UpdateTeamNameParams{OrgID: org, ID: team, Name: name})
		if err != nil {
			return err
		}
		return record(ctx, q, user, meta, org, "team.updated", "team", team, result.Version)
	})
	return result, err
}

func (s *Service) ListTeamMembers(ctx context.Context, user, org, team uuid.UUID, cursor *string, limit int32) (TeamMemberPage, error) {
	after, err := pageStart(cursor, limit)
	if err != nil {
		return TeamMemberPage{}, err
	}
	var result TeamMemberPage
	err = s.inTeam(ctx, user, org, team, false, func(q *tenantTx, row sqlcdb.Team, policy access.Team) error {
		if !policy.CanReadRoster() {
			return ErrForbidden
		}
		rows, err := q.ListTeamMembers(ctx, sqlcdb.ListTeamMembersParams{OrgID: org, TeamID: team, AfterID: after, PageSize: limit + 1})
		if err != nil {
			return err
		}
		if len(rows) > int(limit) {
			rows = rows[:limit]
			result.NextCursor = encodeCursor(rows[limit-1].UserID)
		}
		result.Items = make([]TeamMember, len(rows))
		for i, member := range rows {
			result.Items[i] = TeamMember(member)
		}
		result.Version = row.Version
		return nil
	})
	return result, err
}

func (s *Service) SetTeamMember(ctx context.Context, actor, org, team, user uuid.UUID, meta AuditMeta, role string, tag *string) (TeamMember, int64, error) {
	return s.changeTeamMember(ctx, actor, org, team, user, meta, &role, tag)
}

func (s *Service) RemoveTeamMember(ctx context.Context, actor, org, team, user uuid.UUID, meta AuditMeta, tag *string) (int64, error) {
	_, version, err := s.changeTeamMember(ctx, actor, org, team, user, meta, nil, tag)
	return version, err
}

func (s *Service) changeTeamMember(ctx context.Context, actor, org, team, user uuid.UUID, meta AuditMeta, role *string, tag *string) (TeamMember, int64, error) {
	var result TeamMember
	var version int64
	err := s.inTeam(ctx, actor, org, team, true, func(q *tenantTx, row sqlcdb.Team, policy access.Team) error {
		if !policy.CanAdminister() {
			return ErrForbidden
		}
		old, err := teamRole(ctx, q, org, team, user)
		if err != nil {
			return err
		}
		next := ""
		if role != nil {
			next = *role
			if next != access.TeamLead && next != access.TeamMember {
				return ErrInvalidRole
			}
		}
		if !policy.CanChangeMember(old, next) {
			return ErrForbidden
		}
		if err := checkVersion(tag, row.Version); err != nil {
			return err
		}
		action := "team.member_removed"
		if role == nil {
			if old == "" {
				return ErrNotFound
			}
			if err := q.DeleteTeamMember(ctx, sqlcdb.DeleteTeamMemberParams{OrgID: org, TeamID: team, UserID: user}); err != nil {
				return err
			}
		} else {
			member, err := q.GetOrgMember(ctx, sqlcdb.GetOrgMemberParams{OrgID: org, UserID: user})
			if errors.Is(err, pgx.ErrNoRows) {
				return ErrNotFound
			}
			if err != nil {
				return err
			}
			if !member.Active || member.Role == string(access.Guest) {
				return ErrIneligibleMember
			}
			// A plugin's identity reaches projects only through its install's grants.
			if managed, err := pluginIdentity(ctx, q, org, user); err != nil || managed {
				return cmp.Or(err, ErrIneligibleMember)
			}
			result = TeamMember{UserID: user, DisplayName: member.DisplayName, Role: next, Active: true}
			if next == old {
				version = row.Version
				return nil
			}
			if err := q.SetTeamMember(ctx, sqlcdb.SetTeamMemberParams{OrgID: org, TeamID: team, UserID: user, Role: next}); err != nil {
				return err
			}
			action = "team.member_set"
		}
		version, err = q.BumpTeamVersion(ctx, sqlcdb.BumpTeamVersionParams{OrgID: org, ID: team})
		if err != nil {
			return err
		}
		return record(ctx, q, actor, meta, org, action, "team", team, version)
	})
	return result, version, err
}

func (s *Service) inTeam(ctx context.Context, user, org, team uuid.UUID, write bool, fn func(*tenantTx, sqlcdb.Team, access.Team) error) error {
	return s.inOrganization(ctx, user, org, write, getOrganization, func(q *tenantTx, current Organization) error {
		policy := access.Team{Organization: current.policy()}
		if !policy.CanRead() {
			return ErrNotFound
		}
		row, err := getTeam(ctx, q, org, team)
		if err != nil {
			return err
		}
		policy.Role, err = teamRole(ctx, q, org, team, user)
		if err != nil {
			return err
		}
		return fn(q, row, policy)
	})
}

func getTeam(ctx context.Context, q *tenantTx, org, team uuid.UUID) (sqlcdb.Team, error) {
	row, err := q.GetTeam(ctx, sqlcdb.GetTeamParams{OrgID: org, ID: team})
	if errors.Is(err, pgx.ErrNoRows) {
		err = ErrNotFound
	}
	return row, err
}

func teamRole(ctx context.Context, q *tenantTx, org, team, user uuid.UUID) (string, error) {
	role, err := q.GetTeamRole(ctx, sqlcdb.GetTeamRoleParams{OrgID: org, TeamID: team, UserID: user})
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	return role, err
}

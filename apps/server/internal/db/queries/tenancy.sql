-- name: ListMyOrganizations :many
SELECT o.id, o.slug, o.name, o.version, m.role, o.public_boards, o.require_two_factor,
  two_factor_compliant(u.id)::boolean AS caller_compliant
FROM organizations o
JOIN org_memberships m ON m.org_id = o.id
JOIN users u ON u.id = m.user_id AND u.status = 'active'
WHERE m.user_id = sqlc.arg(user_id) AND o.id > sqlc.arg(after_id) AND o.deleted_at IS NULL
ORDER BY o.id
LIMIT sqlc.arg(page_size);

-- name: GetMyOrganization :one
SELECT o.id, o.slug, o.name, o.version, m.role, o.public_boards, o.require_two_factor,
  two_factor_compliant(u.id)::boolean AS caller_compliant
FROM organizations o
JOIN org_memberships m ON m.org_id = o.id
JOIN users u ON u.id = m.user_id AND u.status = 'active'
WHERE o.id = sqlc.arg(org_id) AND m.user_id = sqlc.arg(user_id) AND o.deleted_at IS NULL;

-- name: LockOrganization :one
SELECT id FROM organizations WHERE id = $1 FOR UPDATE;

-- name: LockInstanceAdministrator :one
SELECT id FROM users WHERE id = $1 AND status = 'active' AND is_instance_admin FOR SHARE;

-- name: CreateOrganization :one
INSERT INTO organizations (id, slug, name) VALUES ($1, $2, $3) RETURNING *;

-- name: UpdateOrganization :one
UPDATE organizations SET name = $2, public_boards = $3, require_two_factor = $4, version = version + 1 WHERE id = $1 RETURNING *;

-- name: CreateOrgMembership :exec
INSERT INTO org_memberships (org_id, user_id, role) VALUES ($1, $2, $3);

-- name: CreateTeam :one
INSERT INTO teams (org_id, slug, name) VALUES ($1, $2, $3) RETURNING *;

-- name: CreateTeamMembership :exec
INSERT INTO team_memberships (org_id, team_id, user_id, role) VALUES ($1, $2, $3, $4);

-- name: CreateProject :one
INSERT INTO projects (org_id, owning_team_id, slug, key, name, visibility)
VALUES ($1, $2, $3, $4, $5, $6) RETURNING *;

-- name: CreateProjectCounter :exec
INSERT INTO project_counters (org_id, project_id) VALUES ($1, $2);

-- name: BumpOrganizationVersion :one
UPDATE organizations SET version = version + 1 WHERE id = $1 RETURNING version;

-- name: ListOrgMembers :many
SELECT m.user_id, u.email, u.display_name, m.role, u.status = 'active' AS active, u.kind
FROM org_memberships m JOIN users u ON u.id = m.user_id
WHERE m.org_id = sqlc.arg(org_id) AND m.user_id > sqlc.arg(after_id)
ORDER BY m.user_id LIMIT sqlc.arg(page_size);

-- name: GetOrgMember :one
SELECT m.user_id, u.email, u.display_name, m.role, u.status = 'active' AS active, u.kind
FROM org_memberships m JOIN users u ON u.id = m.user_id
WHERE m.org_id = $1 AND m.user_id = $2;

-- name: IsOrgMemberByEmail :one
SELECT EXISTS (
  SELECT FROM org_memberships m JOIN users u ON u.id = m.user_id
  WHERE m.org_id = $1 AND u.email_normalized = $2
);

-- name: HasOtherActiveOwner :one
SELECT EXISTS (
  SELECT FROM org_memberships m JOIN users u ON u.id = m.user_id
  WHERE m.org_id = $1 AND m.user_id <> $2 AND m.role = 'owner' AND u.status = 'active'
);

-- name: UpdateOrgMemberRole :exec
UPDATE org_memberships SET role = $3 WHERE org_id = $1 AND user_id = $2;

-- name: DeleteOrgMember :exec
DELETE FROM org_memberships WHERE org_id = $1 AND user_id = $2;

-- name: DeleteOrgMemberTeamMemberships :exec
DELETE FROM team_memberships WHERE org_id = $1 AND user_id = $2;

-- name: DeleteOrgMemberElevatedProjectGrants :exec
DELETE FROM project_grants WHERE org_id = $1 AND user_id = $2 AND role IN ('manager', 'contributor');

-- name: InsertOrgInvite :one
INSERT INTO org_invites (org_id, token_hash, email_normalized, role, created_by, expires_at)
VALUES ($1, $2, $3, $4, $5, $6)
RETURNING id, email_normalized, role, created_at, expires_at;

-- name: ListOpenOrgInvites :many
SELECT id, email_normalized, role, created_at, expires_at
FROM org_invites
WHERE org_id = sqlc.arg(org_id) AND id > sqlc.arg(after_id)
  AND redeemed_at IS NULL AND revoked_at IS NULL AND expires_at > statement_timestamp()
ORDER BY id LIMIT sqlc.arg(page_size);

-- name: GetOpenOrgInviteByID :one
SELECT role FROM org_invites
WHERE org_id = $1 AND id = $2 AND redeemed_at IS NULL AND revoked_at IS NULL
  AND expires_at > statement_timestamp();

-- name: GetOpenOrgInviteByHash :one
SELECT id, email_normalized, role, created_by
FROM org_invites
WHERE org_id = $1 AND token_hash = $2 AND redeemed_at IS NULL AND revoked_at IS NULL
  AND expires_at > statement_timestamp();

-- name: RetireExpiredOrgInvites :exec
UPDATE org_invites SET revoked_at = statement_timestamp()
WHERE org_id = $1 AND email_normalized = $2 AND redeemed_at IS NULL AND revoked_at IS NULL
  AND expires_at <= statement_timestamp();

-- name: RevokeOrgInvite :execrows
UPDATE org_invites SET revoked_at = statement_timestamp()
WHERE org_id = $1 AND id = $2 AND redeemed_at IS NULL AND revoked_at IS NULL
  AND expires_at > statement_timestamp();

-- name: RevokeOrgInvitesByIssuer :exec
UPDATE org_invites SET revoked_at = statement_timestamp()
WHERE org_id = $1 AND created_by = $2 AND redeemed_at IS NULL AND revoked_at IS NULL;

-- name: CompleteOrgInvite :execrows
UPDATE org_invites SET redeemed_at = statement_timestamp(), redeemed_user_id = $3
WHERE org_id = $1 AND id = $2 AND redeemed_at IS NULL AND revoked_at IS NULL
  AND expires_at > statement_timestamp();

-- name: ShareOrganizationLock :one
SELECT id FROM organizations WHERE id = $1 FOR SHARE;

-- name: LockInvitedAccount :one
SELECT id FROM users WHERE id = $1 AND email_normalized = $2 AND status = 'active' FOR SHARE;

-- name: LockActivePerson :one
SELECT id FROM users WHERE id = $1 AND status = 'active' AND kind = 'person' FOR SHARE;

-- name: ListAllOrganizations :many
SELECT o.id, o.slug, o.name, o.deleted_at, EXISTS (SELECT FROM org_memberships m WHERE m.org_id = o.id AND m.user_id = sqlc.arg(user_id)) AS is_member
FROM organizations o
WHERE o.id > sqlc.arg(after_id)
ORDER BY o.id
LIMIT sqlc.arg(page_size);

-- name: HasOrgMembership :one
SELECT EXISTS (SELECT FROM org_memberships WHERE org_id = $1 AND user_id = $2);

-- name: SoftDeleteOrganization :one
UPDATE organizations SET deleted_at = statement_timestamp(), version = version + 1 WHERE id = $1 AND deleted_at IS NULL RETURNING version;

-- name: RestoreOrganization :one
UPDATE organizations SET deleted_at = NULL, version = version + 1 WHERE id = $1 AND deleted_at IS NOT NULL RETURNING version;

-- name: PurgeOrganization :exec
SELECT purge_organization(sqlc.arg(id)::uuid);

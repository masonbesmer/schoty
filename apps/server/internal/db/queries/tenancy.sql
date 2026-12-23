-- name: ListMyWorkspaces :many
SELECT o.id, o.slug, o.name, o.version, m.role, o.public_boards, o.require_two_factor,
  two_factor_compliant(u.id)::boolean AS caller_compliant
FROM workspaces o
JOIN workspace_memberships m ON m.workspace_id = o.id
JOIN users u ON u.id = m.user_id AND u.status = 'active'
WHERE m.user_id = sqlc.arg(user_id) AND o.id > sqlc.arg(after_id) AND o.deleted_at IS NULL
ORDER BY o.id
LIMIT sqlc.arg(page_size);

-- name: GetMyWorkspace :one
SELECT o.id, o.slug, o.name, o.version, m.role, o.public_boards, o.require_two_factor,
  two_factor_compliant(u.id)::boolean AS caller_compliant
FROM workspaces o
JOIN workspace_memberships m ON m.workspace_id = o.id
JOIN users u ON u.id = m.user_id AND u.status = 'active'
WHERE o.id = sqlc.arg(workspace_id) AND m.user_id = sqlc.arg(user_id) AND o.deleted_at IS NULL;

-- name: LockWorkspace :one
SELECT id FROM workspaces WHERE id = $1 FOR UPDATE;

-- name: LockInstanceAdministrator :one
SELECT id FROM users WHERE id = $1 AND status = 'active' AND is_instance_admin FOR SHARE;

-- name: CreateWorkspace :one
INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, $3) RETURNING *;

-- name: UpdateWorkspace :one
UPDATE workspaces SET name = $2, public_boards = $3, require_two_factor = $4, version = version + 1 WHERE id = $1 RETURNING *;

-- name: CreateWorkspaceMembership :exec
INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1, $2, $3);

-- name: CreateProject :one
INSERT INTO projects (workspace_id, slug, key, name, visibility)
VALUES ($1, $2, $3, $4, $5) RETURNING *;

-- name: CreateProjectCounter :exec
INSERT INTO project_counters (workspace_id, project_id) VALUES ($1, $2);

-- name: BumpWorkspaceVersion :one
UPDATE workspaces SET version = version + 1 WHERE id = $1 RETURNING version;

-- name: ListWorkspaceMembers :many
SELECT m.user_id, u.email, u.display_name, m.role, u.status = 'active' AS active, u.kind
FROM workspace_memberships m JOIN users u ON u.id = m.user_id
WHERE m.workspace_id = sqlc.arg(workspace_id) AND m.user_id > sqlc.arg(after_id)
ORDER BY m.user_id LIMIT sqlc.arg(page_size);

-- name: GetWorkspaceMember :one
SELECT m.user_id, u.email, u.display_name, m.role, u.status = 'active' AS active, u.kind
FROM workspace_memberships m JOIN users u ON u.id = m.user_id
WHERE m.workspace_id = $1 AND m.user_id = $2;

-- name: IsWorkspaceMemberByEmail :one
SELECT EXISTS (
  SELECT FROM workspace_memberships m JOIN users u ON u.id = m.user_id
  WHERE m.workspace_id = $1 AND u.email_normalized = $2
);

-- name: HasOtherActiveOwner :one
SELECT EXISTS (
  SELECT FROM workspace_memberships m JOIN users u ON u.id = m.user_id
  WHERE m.workspace_id = $1 AND m.user_id <> $2 AND m.role = 'owner' AND u.status = 'active'
);

-- name: UpdateWorkspaceMemberRole :exec
UPDATE workspace_memberships SET role = $3 WHERE workspace_id = $1 AND user_id = $2;

-- name: DeleteWorkspaceMember :exec
DELETE FROM workspace_memberships WHERE workspace_id = $1 AND user_id = $2;

-- name: DeleteWorkspaceMemberElevatedProjectGrants :many
DELETE FROM project_grants WHERE workspace_id = $1 AND user_id = $2 AND role IN ('manager', 'contributor') RETURNING project_id, role;

-- name: InsertWorkspaceInvite :one
INSERT INTO workspace_invites (workspace_id, token_hash, email_normalized, role, created_by, expires_at)
VALUES ($1, $2, $3, $4, $5, $6)
RETURNING id, email_normalized, role, created_at, expires_at, created_by, (SELECT u.display_name FROM users u WHERE u.id = created_by) AS created_by_name;

-- name: ListWorkspaceInvites :many
-- Nobody accepted or revoked them; expired ones included, so that they can be renewed (ADR 0180).
SELECT i.id, i.email_normalized, i.role, i.created_at, i.expires_at, i.created_by, u.display_name AS created_by_name
FROM workspace_invites i JOIN users u ON u.id = i.created_by
WHERE i.workspace_id = sqlc.arg(workspace_id) AND i.id > sqlc.arg(after_id)
  AND i.redeemed_at IS NULL AND i.revoked_at IS NULL
ORDER BY i.id LIMIT sqlc.arg(page_size);

-- name: GetWorkspaceInviteByID :one
SELECT role, email_normalized FROM workspace_invites
WHERE workspace_id = $1 AND id = $2 AND redeemed_at IS NULL AND revoked_at IS NULL;

-- name: GetOpenWorkspaceInviteByHash :one
SELECT id, email_normalized, role, created_by
FROM workspace_invites
WHERE workspace_id = $1 AND token_hash = $2 AND redeemed_at IS NULL AND revoked_at IS NULL
  AND expires_at > statement_timestamp();

-- name: RetireExpiredWorkspaceInvites :exec
UPDATE workspace_invites SET revoked_at = statement_timestamp()
WHERE workspace_id = $1 AND email_normalized = $2 AND redeemed_at IS NULL AND revoked_at IS NULL
  AND expires_at <= statement_timestamp();

-- name: RevokeWorkspaceInvite :execrows
UPDATE workspace_invites SET revoked_at = statement_timestamp()
WHERE workspace_id = $1 AND id = $2 AND redeemed_at IS NULL AND revoked_at IS NULL;

-- name: RevokeWorkspaceInvitesByIssuer :many
UPDATE workspace_invites SET revoked_at = statement_timestamp()
WHERE workspace_id = $1 AND created_by = $2 AND role = ANY(sqlc.arg(roles)::text[]) AND redeemed_at IS NULL AND revoked_at IS NULL
RETURNING id, role;

-- name: CompleteWorkspaceInvite :execrows
UPDATE workspace_invites SET redeemed_at = statement_timestamp(), redeemed_user_id = $3
WHERE workspace_id = $1 AND id = $2 AND redeemed_at IS NULL AND revoked_at IS NULL
  AND expires_at > statement_timestamp();

-- name: ShareWorkspaceLock :one
SELECT id FROM workspaces WHERE id = $1 FOR SHARE;

-- name: LockInvitedAccount :one
SELECT id FROM users WHERE id = $1 AND email_normalized = $2 AND status = 'active' FOR SHARE;

-- name: LockActivePerson :one
SELECT id FROM users WHERE id = $1 AND status = 'active' AND kind = 'person' FOR SHARE;

-- name: ListAllWorkspaces :many
SELECT o.id, o.slug, o.name, o.deleted_at, EXISTS (SELECT FROM workspace_memberships m WHERE m.workspace_id = o.id AND m.user_id = sqlc.arg(user_id)) AS is_member,
  o.deleted_by, d.display_name AS deleted_by_name
FROM workspaces o LEFT JOIN users d ON d.id = o.deleted_by
WHERE o.id > sqlc.arg(after_id)
ORDER BY o.id
LIMIT sqlc.arg(page_size);

-- name: HasWorkspaceMembership :one
SELECT EXISTS (SELECT FROM workspace_memberships WHERE workspace_id = $1 AND user_id = $2);

-- name: SoftDeleteWorkspace :one
UPDATE workspaces SET deleted_at = statement_timestamp(), deleted_by = sqlc.arg(deleted_by)::uuid, version = version + 1
WHERE id = sqlc.arg(id) AND deleted_at IS NULL RETURNING version;

-- name: RestoreWorkspace :one
UPDATE workspaces SET deleted_at = NULL, deleted_by = NULL, version = version + 1 WHERE id = $1 AND deleted_at IS NOT NULL RETURNING version;

-- name: PurgeWorkspace :exec
SELECT purge_workspace(sqlc.arg(id)::uuid);

-- name: PurgeImportPlaceholders :one
-- Deletes the placeholder accounts of imported workspaces that are all purged, unless something still refers to them (ADR 0181).
SELECT purge_import_placeholders();

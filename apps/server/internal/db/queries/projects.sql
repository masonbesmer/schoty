-- name: ListProjectAccess :many
SELECT sqlc.embed(p),
  COALESCE(own.role, '') AS owning_team_role,
  COALESCE(direct.role, '') AS user_grant,
  ARRAY(SELECT g.role FROM project_grants g
        JOIN team_memberships tm ON tm.workspace_id = g.workspace_id AND tm.team_id = g.team_id
        WHERE g.workspace_id = p.workspace_id AND g.project_id = p.id AND tm.user_id = sqlc.arg(actor_id))::text[] AS team_grants,
  -- A plugin's service identity reaches only projects granted to it directly (ADR 0053).
  EXISTS (SELECT FROM plugin_installs pi WHERE pi.workspace_id = p.workspace_id AND pi.user_id = sqlc.arg(actor_id)) AS grants_only
FROM projects p
LEFT JOIN team_memberships own ON own.workspace_id = p.workspace_id AND own.team_id = p.owning_team_id
  AND own.user_id = sqlc.arg(actor_id)
LEFT JOIN project_grants direct ON direct.workspace_id = p.workspace_id AND direct.project_id = p.id
  AND direct.user_id = sqlc.arg(actor_id)
WHERE p.workspace_id = sqlc.arg(workspace_id) AND p.id > sqlc.arg(after_id)
  AND (sqlc.narg(project_id)::uuid IS NULL OR p.id = sqlc.narg(project_id)::uuid)
  AND (sqlc.arg(include_archived)::boolean OR p.archived_at IS NULL) AND p.deleted_at IS NULL
ORDER BY p.id LIMIT sqlc.arg(page_size);

-- name: ListNotificationRecipients :many
-- ListProjectAccess for many users of one project, with each user's mute rule and channel
-- preferences for a kind, and whether the two-factor policy refuses them (ADR 0057): the
-- notification fan-out's one lookup (ADR 0056). Keep the access columns in step with ListProjectAccess.
SELECT m.user_id, m.role, u.status = 'active' AS active, u.kind = 'person' AS person, sqlc.embed(p),
  COALESCE(own.role, '') AS owning_team_role,
  COALESCE(direct.role, '') AS user_grant,
  ARRAY(SELECT g.role FROM project_grants g
        JOIN team_memberships tm ON tm.workspace_id = g.workspace_id AND tm.team_id = g.team_id
        WHERE g.workspace_id = p.workspace_id AND g.project_id = p.id AND tm.user_id = m.user_id)::text[] AS team_grants,
  EXISTS (SELECT FROM plugin_installs pi WHERE pi.workspace_id = p.workspace_id AND pi.user_id = m.user_id) AS grants_only,
  COALESCE(r.level = 'mute', false)::boolean AS muted, pref.in_app, pref.email, pref.push,
  (o.require_two_factor AND NOT two_factor_compliant(m.user_id))::boolean AS two_factor_refused
FROM workspace_memberships m
JOIN workspaces o ON o.id = m.workspace_id
JOIN users u ON u.id = m.user_id
JOIN projects p ON p.workspace_id = m.workspace_id AND p.id = sqlc.arg(project_id) AND p.deleted_at IS NULL
LEFT JOIN team_memberships own ON own.workspace_id = p.workspace_id AND own.team_id = p.owning_team_id
  AND own.user_id = m.user_id
LEFT JOIN project_grants direct ON direct.workspace_id = p.workspace_id AND direct.project_id = p.id
  AND direct.user_id = m.user_id
LEFT JOIN notification_rules r ON r.workspace_id = m.workspace_id AND r.user_id = m.user_id AND r.project_id = p.id
LEFT JOIN notification_preferences pref ON pref.workspace_id = m.workspace_id AND pref.user_id = m.user_id AND pref.kind = sqlc.arg(kind)
WHERE m.workspace_id = sqlc.arg(workspace_id) AND m.user_id = ANY(sqlc.arg(user_ids)::uuid[]);

-- name: UpdateProjectSettings :one
UPDATE projects SET name = $3, visibility = $4, owning_team_id = $5, version = version + 1
WHERE workspace_id = $1 AND id = $2 RETURNING *;

-- name: SetProjectArchiveState :one
UPDATE projects SET archived_at = CASE WHEN sqlc.arg(archive)::boolean THEN statement_timestamp() ELSE NULL END,
  version = version + 1
WHERE workspace_id = $1 AND id = $2 RETURNING *;

-- name: BumpProjectVersion :one
UPDATE projects SET version = version + 1 WHERE workspace_id = $1 AND id = $2 RETURNING version;

-- name: ListProjectGrants :many
SELECT * FROM project_grants
WHERE workspace_id = sqlc.arg(workspace_id) AND project_id = sqlc.arg(project_id) AND id > sqlc.arg(after_id)
ORDER BY id LIMIT sqlc.arg(page_size);

-- name: InsertProjectGrant :one
INSERT INTO project_grants (workspace_id, project_id, user_id, team_id, role)
VALUES ($1, $2, $3, $4, $5) RETURNING *;

-- name: DeleteProjectGrant :execrows
DELETE FROM project_grants WHERE workspace_id = $1 AND project_id = $2 AND id = $3;

-- name: BumpProjectsForRemovedWorkspaceGrants :exec
UPDATE projects p SET version = p.version + 1
FROM project_grants g
WHERE p.workspace_id = sqlc.arg(workspace_id) AND g.workspace_id = p.workspace_id AND g.project_id = p.id
  AND g.user_id = sqlc.arg(user_id)
  AND (NOT sqlc.arg(elevated_only)::boolean OR g.role IN ('manager', 'contributor'));

-- name: ListAssigneeCandidates :many
-- The assignee rule's lookup (ADR 0059): active members who are not guests and not plugin
-- identities (ADR 0053), with ListProjectAccess's columns for one project; the caller
-- keeps those who can read it. Keep the access columns in step with ListProjectAccess.
SELECT m.user_id, u.display_name, m.role, sqlc.embed(p),
  COALESCE(own.role, '') AS owning_team_role,
  COALESCE(direct.role, '') AS user_grant,
  ARRAY(SELECT g.role FROM project_grants g
        JOIN team_memberships tm ON tm.workspace_id = g.workspace_id AND tm.team_id = g.team_id
        WHERE g.workspace_id = p.workspace_id AND g.project_id = p.id AND tm.user_id = m.user_id)::text[] AS team_grants
FROM workspace_memberships m
JOIN users u ON u.id = m.user_id AND u.status = 'active'
JOIN projects p ON p.workspace_id = m.workspace_id AND p.id = sqlc.arg(project_id) AND p.deleted_at IS NULL
LEFT JOIN team_memberships own ON own.workspace_id = p.workspace_id AND own.team_id = p.owning_team_id
  AND own.user_id = m.user_id
LEFT JOIN project_grants direct ON direct.workspace_id = p.workspace_id AND direct.project_id = p.id
  AND direct.user_id = m.user_id
WHERE m.workspace_id = sqlc.arg(workspace_id) AND m.role <> 'guest' AND m.user_id > sqlc.arg(after_id)
  AND (sqlc.narg(user_ids)::uuid[] IS NULL OR m.user_id = ANY(sqlc.narg(user_ids)::uuid[]))
  AND NOT EXISTS (SELECT FROM plugin_installs pi WHERE pi.workspace_id = m.workspace_id AND pi.user_id = m.user_id)
ORDER BY m.user_id LIMIT sqlc.arg(page_size);

-- name: SoftDeleteProject :one
UPDATE projects SET deleted_at = statement_timestamp(), version = version + 1 WHERE workspace_id = $1 AND id = $2 AND deleted_at IS NULL RETURNING version;

-- name: RestoreProject :one
UPDATE projects SET deleted_at = NULL, version = version + 1 WHERE workspace_id = $1 AND id = $2 AND deleted_at IS NOT NULL AND purged_at IS NULL RETURNING version;

-- name: ListDeletedProjects :many
SELECT id, key, name, deleted_at FROM projects WHERE workspace_id = $1 AND deleted_at IS NOT NULL AND purged_at IS NULL ORDER BY deleted_at DESC LIMIT 200;

-- name: PurgeProject :many
SELECT id::uuid FROM purge_project(sqlc.arg(workspace_id)::uuid, sqlc.arg(id)::uuid) AS id;

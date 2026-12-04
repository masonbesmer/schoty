-- name: ListProjectAccess :many
SELECT sqlc.embed(p),
  COALESCE(own.role, '') AS owning_team_role,
  COALESCE(direct.role, '') AS user_grant,
  ARRAY(SELECT g.role FROM project_grants g
        JOIN team_memberships tm ON tm.org_id = g.org_id AND tm.team_id = g.team_id
        WHERE g.org_id = p.org_id AND g.project_id = p.id AND tm.user_id = sqlc.arg(actor_id))::text[] AS team_grants,
  -- A plugin's service identity reaches only projects granted to it directly (ADR 0053).
  EXISTS (SELECT FROM plugin_installs pi WHERE pi.org_id = p.org_id AND pi.user_id = sqlc.arg(actor_id)) AS grants_only
FROM projects p
LEFT JOIN team_memberships own ON own.org_id = p.org_id AND own.team_id = p.owning_team_id
  AND own.user_id = sqlc.arg(actor_id)
LEFT JOIN project_grants direct ON direct.org_id = p.org_id AND direct.project_id = p.id
  AND direct.user_id = sqlc.arg(actor_id)
WHERE p.org_id = sqlc.arg(org_id) AND p.id > sqlc.arg(after_id)
  AND (sqlc.narg(project_id)::uuid IS NULL OR p.id = sqlc.narg(project_id)::uuid)
  AND (sqlc.arg(include_archived)::boolean OR p.archived_at IS NULL)
ORDER BY p.id LIMIT sqlc.arg(page_size);

-- name: UpdateProjectSettings :one
UPDATE projects SET name = $3, visibility = $4, owning_team_id = $5, version = version + 1
WHERE org_id = $1 AND id = $2 RETURNING *;

-- name: SetProjectArchiveState :one
UPDATE projects SET archived_at = CASE WHEN sqlc.arg(archive)::boolean THEN statement_timestamp() ELSE NULL END,
  version = version + 1
WHERE org_id = $1 AND id = $2 RETURNING *;

-- name: BumpProjectVersion :one
UPDATE projects SET version = version + 1 WHERE org_id = $1 AND id = $2 RETURNING version;

-- name: ListProjectGrants :many
SELECT * FROM project_grants
WHERE org_id = sqlc.arg(org_id) AND project_id = sqlc.arg(project_id) AND id > sqlc.arg(after_id)
ORDER BY id LIMIT sqlc.arg(page_size);

-- name: InsertProjectGrant :one
INSERT INTO project_grants (org_id, project_id, user_id, team_id, role)
VALUES ($1, $2, $3, $4, $5) RETURNING *;

-- name: DeleteProjectGrant :execrows
DELETE FROM project_grants WHERE org_id = $1 AND project_id = $2 AND id = $3;

-- name: BumpProjectsForRemovedOrgGrants :exec
UPDATE projects p SET version = p.version + 1
FROM project_grants g
WHERE p.org_id = sqlc.arg(org_id) AND g.org_id = p.org_id AND g.project_id = p.id
  AND g.user_id = sqlc.arg(user_id)
  AND (NOT sqlc.arg(elevated_only)::boolean OR g.role IN ('manager', 'contributor'));

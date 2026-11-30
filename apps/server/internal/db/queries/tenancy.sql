-- name: ListMyOrganizations :many
SELECT o.id, o.slug, o.name, o.version, m.role
FROM organizations o
JOIN org_memberships m ON m.org_id = o.id
JOIN users u ON u.id = m.user_id AND u.status = 'active'
WHERE m.user_id = sqlc.arg(user_id) AND o.id > sqlc.arg(after_id)
ORDER BY o.id
LIMIT sqlc.arg(page_size);

-- name: GetMyOrganization :one
SELECT o.id, o.slug, o.name, o.version, m.role
FROM organizations o
JOIN org_memberships m ON m.org_id = o.id
JOIN users u ON u.id = m.user_id AND u.status = 'active'
WHERE o.id = sqlc.arg(org_id) AND m.user_id = sqlc.arg(user_id);

-- name: LockOrganization :one
SELECT id FROM organizations WHERE id = $1 FOR UPDATE;

-- name: LockInstanceAdministrator :one
SELECT id FROM users WHERE id = $1 AND status = 'active' AND is_instance_admin FOR SHARE;

-- name: CreateOrganization :one
INSERT INTO organizations (id, slug, name) VALUES ($1, $2, $3) RETURNING *;

-- name: UpdateOrganizationName :one
UPDATE organizations SET name = $2, version = version + 1 WHERE id = $1 RETURNING *;

-- name: CreateOrgMembership :exec
INSERT INTO org_memberships (org_id, user_id, role) VALUES ($1, $2, $3);

-- name: CreateTeam :one
INSERT INTO teams (org_id, slug, name) VALUES ($1, $2, $3) RETURNING *;

-- name: CreateTeamMembership :exec
INSERT INTO team_memberships (org_id, team_id, user_id, role) VALUES ($1, $2, $3, $4);

-- name: CreateProject :one
INSERT INTO projects (org_id, owning_team_id, slug, key, name)
VALUES ($1, $2, $3, $4, $5) RETURNING *;

-- name: CreateProjectCounter :exec
INSERT INTO project_counters (org_id, project_id) VALUES ($1, $2);

-- name: AppendTenantEvent :exec
INSERT INTO outbox_events (org_id, type, resource_type, resource_id, version)
VALUES ($1, $2, $3, $4, $5);

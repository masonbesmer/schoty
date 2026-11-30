-- name: GetTeam :one
SELECT * FROM teams WHERE org_id = $1 AND id = $2;

-- name: ListTeams :many
SELECT * FROM teams WHERE org_id = sqlc.arg(org_id) AND id > sqlc.arg(after_id)
ORDER BY id LIMIT sqlc.arg(page_size);

-- name: UpdateTeamName :one
UPDATE teams SET name = $3, version = version + 1 WHERE org_id = $1 AND id = $2 RETURNING *;

-- name: BumpTeamVersion :one
UPDATE teams SET version = version + 1 WHERE org_id = $1 AND id = $2 RETURNING version;

-- name: BumpTeamsForRemovedOrgMember :exec
UPDATE teams t SET version = t.version + 1 FROM team_memberships tm
WHERE t.org_id = sqlc.arg(org_id) AND tm.org_id = t.org_id AND tm.team_id = t.id
  AND tm.user_id = sqlc.arg(user_id);

-- name: GetTeamRole :one
SELECT role FROM team_memberships WHERE org_id = $1 AND team_id = $2 AND user_id = $3;

-- name: ListTeamMembers :many
SELECT tm.user_id, u.display_name, tm.role, u.status = 'active' AS active
FROM team_memberships tm JOIN users u ON u.id = tm.user_id
WHERE tm.org_id = sqlc.arg(org_id) AND tm.team_id = sqlc.arg(team_id) AND tm.user_id > sqlc.arg(after_id)
ORDER BY tm.user_id LIMIT sqlc.arg(page_size);

-- name: SetTeamMember :exec
INSERT INTO team_memberships (org_id, team_id, user_id, role) VALUES ($1, $2, $3, $4)
ON CONFLICT (org_id, team_id, user_id) DO UPDATE SET role = EXCLUDED.role;

-- name: DeleteTeamMember :exec
DELETE FROM team_memberships WHERE org_id = $1 AND team_id = $2 AND user_id = $3;

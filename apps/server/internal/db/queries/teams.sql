-- name: GetTeam :one
SELECT * FROM teams WHERE workspace_id = $1 AND id = $2;

-- name: ListTeams :many
SELECT * FROM teams WHERE workspace_id = sqlc.arg(workspace_id) AND id > sqlc.arg(after_id)
ORDER BY id LIMIT sqlc.arg(page_size);

-- name: UpdateTeamName :one
UPDATE teams SET name = $3, version = version + 1 WHERE workspace_id = $1 AND id = $2 RETURNING *;

-- name: BumpTeamVersion :one
UPDATE teams SET version = version + 1 WHERE workspace_id = $1 AND id = $2 RETURNING version;

-- name: BumpTeamsForRemovedWorkspaceMember :exec
UPDATE teams t SET version = t.version + 1 FROM team_memberships tm
WHERE t.workspace_id = sqlc.arg(workspace_id) AND tm.workspace_id = t.workspace_id AND tm.team_id = t.id
  AND tm.user_id = sqlc.arg(user_id);

-- name: GetTeamRole :one
SELECT role FROM team_memberships WHERE workspace_id = $1 AND team_id = $2 AND user_id = $3;

-- name: ListTeamMembers :many
SELECT tm.user_id, u.display_name, tm.role, u.status = 'active' AS active
FROM team_memberships tm JOIN users u ON u.id = tm.user_id
WHERE tm.workspace_id = sqlc.arg(workspace_id) AND tm.team_id = sqlc.arg(team_id) AND tm.user_id > sqlc.arg(after_id)
ORDER BY tm.user_id LIMIT sqlc.arg(page_size);

-- name: SetTeamMember :exec
INSERT INTO team_memberships (workspace_id, team_id, user_id, role) VALUES ($1, $2, $3, $4)
ON CONFLICT (workspace_id, team_id, user_id) DO UPDATE SET role = EXCLUDED.role;

-- name: DeleteTeamMember :exec
DELETE FROM team_memberships WHERE workspace_id = $1 AND team_id = $2 AND user_id = $3;

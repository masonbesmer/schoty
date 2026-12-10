-- name: GetDashboard :one
SELECT * FROM dashboards WHERE workspace_id=$1 AND id=$2;

-- name: ScanDashboards :many
SELECT * FROM dashboards WHERE workspace_id=$1 AND id>sqlc.arg(after_id) AND deleted_at IS NULL ORDER BY id LIMIT 100;

-- name: CreateDashboard :one
INSERT INTO dashboards (workspace_id,owner_id,scope,project_id,name,widgets) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *;

-- name: UpdateDashboard :one
UPDATE dashboards SET scope=$3,project_id=$4,name=$5,widgets=$6,version=version+1,updated_at=now()
WHERE workspace_id=$1 AND id=$2 RETURNING *;

-- name: DeleteDashboard :one
UPDATE dashboards SET deleted_at=now(),version=version+1,updated_at=now() WHERE workspace_id=$1 AND id=$2 RETURNING *;

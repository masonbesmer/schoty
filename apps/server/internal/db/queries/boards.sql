-- name: LockView :one
SELECT * FROM saved_views WHERE workspace_id=$1 AND id=$2 FOR UPDATE;

-- name: BumpViewVersion :one
UPDATE saved_views SET version=version+1 WHERE workspace_id=$1 AND id=$2 RETURNING *;

-- name: BumpBoardVersion :one
UPDATE saved_views SET board_version=board_version+1 WHERE workspace_id=$1 AND id=$2 RETURNING board_version;

-- name: ListBoardColumns :many
SELECT * FROM board_columns WHERE workspace_id=$1 AND view_id=$2 ORDER BY position, id;

-- name: GetBoardColumn :one
SELECT * FROM board_columns WHERE workspace_id=$1 AND view_id=$2 AND id=$3;

-- name: SaveBoardColumn :exec
INSERT INTO board_columns (workspace_id,view_id,id,name,position,wip_limit) VALUES ($1,$2,$3,$4,$5,sqlc.narg(wip_limit)::integer)
ON CONFLICT (workspace_id,id) DO UPDATE SET name=excluded.name, position=excluded.position, wip_limit=excluded.wip_limit;

-- name: DeleteBoardColumns :exec
DELETE FROM board_columns WHERE workspace_id=$1 AND view_id=$2 AND NOT (id=ANY(sqlc.arg(keep)::uuid[]));

-- name: ListViewMappings :many
SELECT * FROM column_status_mappings WHERE workspace_id=$1 AND view_id=$2 ORDER BY project_id, type_key, status;

-- name: DeleteViewMappings :exec
DELETE FROM column_status_mappings WHERE workspace_id=$1 AND view_id=$2 AND project_id=ANY(sqlc.arg(project_ids)::uuid[]);

-- name: InsertColumnMapping :exec
INSERT INTO column_status_mappings (workspace_id,view_id,column_id,project_id,type_key,status,is_default)
VALUES ($1,$2,$3,$4,$5,$6,$7);

-- name: GetIssueColumn :one
SELECT column_id FROM column_status_mappings
WHERE workspace_id=$1 AND view_id=$2 AND project_id=$3 AND type_key=$4 AND status=$5;

-- name: ListColumnStatuses :many
SELECT status, is_default FROM column_status_mappings
WHERE workspace_id=$1 AND view_id=$2 AND column_id=$3 AND project_id=$4 AND type_key=$5 ORDER BY status;

-- name: GetColumnRanks :many
SELECT issue_id, rank::text AS rank FROM board_ranks
WHERE workspace_id=$1 AND view_id=$2 AND column_id IS NOT DISTINCT FROM sqlc.narg(column_id)::uuid AND issue_id=ANY(sqlc.arg(issue_ids)::uuid[]);

-- name: NextColumnRank :one
SELECT rank::text FROM board_ranks
WHERE workspace_id=$1 AND view_id=$2 AND column_id IS NOT DISTINCT FROM sqlc.narg(column_id)::uuid AND issue_id<>sqlc.arg(issue_id)
  AND rank > sqlc.arg(after)::text COLLATE "C"
ORDER BY rank LIMIT 1;

-- name: PreviousColumnRank :one
SELECT rank::text FROM board_ranks
WHERE workspace_id=$1 AND view_id=$2 AND column_id IS NOT DISTINCT FROM sqlc.narg(column_id)::uuid AND issue_id<>sqlc.arg(issue_id)
  AND rank < sqlc.arg(before)::text COLLATE "C"
ORDER BY rank DESC LIMIT 1;

-- name: LastColumnRank :one
SELECT rank::text FROM board_ranks
WHERE workspace_id=$1 AND view_id=$2 AND column_id IS NOT DISTINCT FROM sqlc.narg(column_id)::uuid AND issue_id<>sqlc.arg(issue_id)
ORDER BY rank DESC LIMIT 1;

-- name: SetBoardRank :exec
INSERT INTO board_ranks (workspace_id,view_id,issue_id,column_id,rank) VALUES ($1,$2,$3,sqlc.narg(column_id)::uuid,$4)
ON CONFLICT (view_id,issue_id) DO UPDATE SET column_id=excluded.column_id, rank=excluded.rank;

-- name: ListWorkflowBoardMappings :many
SELECT m.* FROM column_status_mappings m
JOIN project_type_configs t ON (t.workspace_id,t.project_id,t.type_key)=(m.workspace_id,m.project_id,m.type_key)
WHERE m.workspace_id=$1 AND t.workflow_id=sqlc.arg(workflow_id)::uuid
ORDER BY m.view_id, m.project_id, m.type_key, m.status;

-- name: RepointColumnMapping :execrows
UPDATE column_status_mappings m SET status=sqlc.arg(target)::text,
  is_default = m.is_default AND NOT EXISTS (
    SELECT FROM column_status_mappings d WHERE (d.workspace_id,d.column_id,d.project_id,d.type_key)=(m.workspace_id,m.column_id,m.project_id,m.type_key)
      AND d.is_default AND d.status<>m.status)
WHERE m.workspace_id=sqlc.arg(workspace_id) AND m.view_id=sqlc.arg(view_id) AND m.project_id=sqlc.arg(project_id)
  AND m.type_key=sqlc.arg(type_key) AND m.status=sqlc.arg(source)::text
  AND NOT EXISTS (
    SELECT FROM column_status_mappings e WHERE e.workspace_id=m.workspace_id AND e.view_id=m.view_id
      AND e.project_id=m.project_id AND e.type_key=m.type_key AND e.status=sqlc.arg(target)::text);

-- name: DeleteColumnMapping :exec
DELETE FROM column_status_mappings WHERE workspace_id=$1 AND view_id=$2 AND project_id=$3 AND type_key=$4 AND status=$5;

-- name: CreateDefaultBoard :one
SELECT schoty_create_default_board(sqlc.arg(workspace_id)::uuid, sqlc.arg(project_id)::uuid, sqlc.arg(owner_id)::uuid)::uuid;

-- name: GetDefaultBoard :one
SELECT * FROM saved_views WHERE workspace_id=$1 AND project_id=$2 AND project_default AND deleted_at IS NULL;

-- name: LockDefaultBoard :one
SELECT * FROM saved_views WHERE workspace_id=$1 AND project_id=$2 AND project_default AND deleted_at IS NULL FOR UPDATE;

-- name: NextDefaultBoard :one
SELECT id FROM saved_views
WHERE workspace_id=$1 AND project_id=$2 AND scope='project' AND id<>sqlc.arg(current)::uuid AND deleted_at IS NULL
  AND owner_id IS NOT NULL AND COALESCE(display->>'layout','board')='board'
ORDER BY id LIMIT 1 FOR UPDATE;

-- name: SetDefaultBoard :exec
UPDATE saved_views SET project_default=true, version=version+1 WHERE workspace_id=$1 AND id=$2;

-- name: MapDefaultBoard :exec
SELECT schoty_map_default_board(sqlc.arg(workspace_id)::uuid, sqlc.arg(project_id)::uuid, sqlc.arg(type_key)::text);

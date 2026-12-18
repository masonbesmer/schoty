-- name: GetPublication :one
SELECT * FROM publications WHERE workspace_id=$1 AND id=$2;

-- name: ListPublications :many
SELECT * FROM publications
WHERE workspace_id=$1 AND project_id=$2 AND id>sqlc.arg(after_id) AND deleted_at IS NULL
ORDER BY id LIMIT sqlc.arg(page_size);

-- name: CreatePublication :one
INSERT INTO publications (workspace_id,project_id,name,layout,fields,issue_ids,token_hash,slug,indexable,publisher_id,active)
VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *;

-- name: UpdatePublication :one
UPDATE publications SET name=$3,layout=$4,fields=$5,issue_ids=$6,slug=$7,indexable=$8,active=$9,publisher_id=$10,
  version=version+1,updated_at=now()
WHERE workspace_id=$1 AND id=$2 RETURNING *;

-- name: RotatePublicationToken :one
UPDATE publications SET token_hash=$3,slug=NULL,publisher_id=$4,version=version+1,updated_at=now()
WHERE workspace_id=$1 AND id=$2 RETURNING *;

-- name: DeletePublication :one
UPDATE publications SET deleted_at=now(),active=false,version=version+1,updated_at=now()
WHERE workspace_id=$1 AND id=$2 RETURNING *;

-- name: ListPublishableIssues :many
SELECT id FROM issues
WHERE workspace_id=$1 AND project_id=$2 AND id=ANY(sqlc.arg(ids)::uuid[]) AND deleted_at IS NULL;

-- name: UnlistPublishedIssue :many
UPDATE publications SET issue_ids=array_remove(issue_ids, sqlc.arg(issue_id)::uuid),version=version+1,updated_at=now()
WHERE workspace_id=$1 AND project_id=$2 AND sqlc.arg(issue_id)::uuid=ANY(issue_ids) RETURNING id, version;

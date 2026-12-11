-- name: CreateIssueTemplate :one
INSERT INTO issue_templates (workspace_id,project_id,name,type_key,title,description,priority,assignee_ids,label_ids,custom_fields,
  start_offset_days,due_offset_days,created_by)
VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *;

-- name: GetIssueTemplate :one
SELECT * FROM issue_templates WHERE workspace_id=$1 AND id=$2;

-- name: LockIssueTemplate :one
SELECT * FROM issue_templates WHERE workspace_id=$1 AND id=$2 FOR UPDATE;

-- name: ListIssueTemplates :many
SELECT * FROM issue_templates WHERE workspace_id=$1 AND project_id=$2 AND id > sqlc.arg(after_id)
ORDER BY id LIMIT sqlc.arg(page_size);

-- name: UpdateIssueTemplate :one
UPDATE issue_templates SET name=$3, type_key=$4, title=$5, description=$6, priority=$7, assignee_ids=$8, label_ids=$9,
  custom_fields=$10, start_offset_days=$11, due_offset_days=$12, version=version+1, updated_at=statement_timestamp()
WHERE workspace_id=$1 AND id=$2 RETURNING *;

-- name: DeleteIssueTemplate :exec
DELETE FROM issue_templates WHERE workspace_id=$1 AND id=$2;

-- name: AllocateIssueNumber :one
UPDATE project_counters SET next_number = next_number + 1
WHERE workspace_id = $1 AND project_id = $2 RETURNING (next_number - 1)::bigint AS issue_number;

-- name: GetProjectIssueStatus :one
SELECT initial_status, active, workflow_id, workflow_version FROM project_type_configs WHERE workspace_id = $1 AND project_id = $2 AND type_key = $3;

-- name: CreateIssue :one
INSERT INTO issues (workspace_id, project_id, number, title, type_key, status, priority, description, start_date, due_date, creator_id, parent_id, milestone_id)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, sqlc.narg(milestone_id)) RETURNING *;

-- name: GetIssue :one
SELECT * FROM issues WHERE workspace_id = $1 AND id = $2;

-- name: LockIssue :one
SELECT * FROM issues WHERE workspace_id = $1 AND id = $2 FOR UPDATE;

-- name: AddIssueAlias :exec
INSERT INTO issue_aliases (workspace_id, prefix, number, issue_id) VALUES ($1, $2, $3, $4);

-- name: ResolveIssueAlias :one
SELECT issue_id FROM issue_aliases WHERE workspace_id = $1 AND prefix = $2 AND number = $3;

-- name: ListIssues :many
SELECT i.* FROM issues i
WHERE i.workspace_id = sqlc.arg(workspace_id) AND i.project_id = ANY(sqlc.arg(project_ids)::uuid[])
  AND (i.deleted_at IS NOT NULL) = sqlc.arg(trashed)::boolean AND i.id > sqlc.arg(after_id)
  AND (sqlc.narg(filter_field)::uuid IS NULL OR schoty_issue_matches_custom(i.workspace_id,i.id,i.project_id,i.type_key,
    sqlc.narg(filter_field)::uuid,sqlc.arg(filter_operator)::text,sqlc.arg(filter_value)::jsonb))
ORDER BY i.id LIMIT sqlc.arg(page_size);

-- name: CountTrashedIssues :one
-- What ListIssues pages through in the trash, in all pages (ADR 0210).
SELECT count(*) FROM issues i
WHERE i.workspace_id = sqlc.arg(workspace_id) AND i.project_id = ANY(sqlc.arg(project_ids)::uuid[]) AND i.deleted_at IS NOT NULL
  AND (sqlc.narg(filter_field)::uuid IS NULL OR schoty_issue_matches_custom(i.workspace_id,i.id,i.project_id,i.type_key,
    sqlc.narg(filter_field)::uuid,sqlc.arg(filter_operator)::text,sqlc.arg(filter_value)::jsonb));

-- name: UpdateIssue :one
UPDATE issues SET title = $3, priority = $4, description = $5, start_date = sqlc.narg(start_date),
  due_date = sqlc.narg(due_date), parent_id = sqlc.narg(parent_id), milestone_id = sqlc.narg(milestone_id),
  updated_at = statement_timestamp(), version = version + 1
WHERE workspace_id = $1 AND id = $2 RETURNING *;

-- name: MoveIssue :one
UPDATE issues SET project_id = $3, number = $4, status = $5, parent_id = NULL, milestone_id = NULL,
  updated_at = statement_timestamp(), version = version + 1
WHERE workspace_id = $1 AND id = $2 RETURNING *;

-- name: SetIssueTrashed :one
UPDATE issues SET deleted_at = CASE WHEN sqlc.arg(trashed)::boolean THEN statement_timestamp() ELSE NULL END,
  updated_at = statement_timestamp(), version = version + 1
WHERE workspace_id = $1 AND id = $2 RETURNING *;

-- name: ListIssueAssignments :many
SELECT a.issue_id, a.user_id
FROM issue_assignees a JOIN workspace_memberships m USING (workspace_id, user_id)
WHERE a.workspace_id = $1 AND a.issue_id = ANY(sqlc.arg(issue_ids)::uuid[])
  AND m.role <> 'guest'
ORDER BY a.user_id;

-- name: ListIssueLabelIDs :many
SELECT issue_id, label_id FROM issue_labels
WHERE workspace_id = $1 AND issue_id = ANY(sqlc.arg(issue_ids)::uuid[]) ORDER BY label_id;

-- name: DeleteIssueAssignees :exec
DELETE FROM issue_assignees WHERE workspace_id = $1 AND issue_id = $2;

-- name: AddIssueAssignees :exec
INSERT INTO issue_assignees (workspace_id, issue_id, user_id)
SELECT sqlc.arg(workspace_id), sqlc.arg(issue_id), unnest(sqlc.arg(user_ids)::uuid[]);

-- name: DeleteIssueLabels :exec
DELETE FROM issue_labels WHERE workspace_id = $1 AND issue_id = $2;

-- name: AddIssueLabels :exec
INSERT INTO issue_labels (workspace_id, issue_id, label_id)
SELECT sqlc.arg(workspace_id), sqlc.arg(issue_id), unnest(sqlc.arg(label_ids)::uuid[]);

-- name: CountApplicableLabels :one
SELECT count(*) FROM labels WHERE workspace_id = $1 AND (project_id IS NULL OR project_id = $2)
  AND id = ANY(sqlc.arg(label_ids)::uuid[]);

-- name: ListIssueLabels :many
SELECT * FROM labels
WHERE workspace_id = sqlc.arg(workspace_id) AND id > sqlc.arg(after_id)
  AND (project_id IS NULL OR project_id = sqlc.narg(project_id))
ORDER BY id LIMIT sqlc.arg(page_size);

-- name: CreateIssueLabel :one
INSERT INTO labels (workspace_id, project_id, name) VALUES ($1, $2, $3) RETURNING *;

-- name: FindIssueMutationReceipt :one
SELECT * FROM issue_mutation_receipts
WHERE workspace_id = $1 AND actor_id = $2 AND operation = $3 AND request_key = $4;

-- name: SaveIssueMutationReceipt :exec
INSERT INTO issue_mutation_receipts (workspace_id, actor_id, operation, request_key, request_digest, source_project_id, issue_id, version, relation_id)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9);

-- name: GetStoredIssueAssignees :many
SELECT user_id FROM issue_assignees WHERE workspace_id = $1 AND issue_id = $2 ORDER BY user_id;

-- name: GetIssueLabel :one
SELECT * FROM labels WHERE workspace_id = $1 AND id = $2;

-- name: BumpIssueVersion :one
UPDATE issues SET version = version + 1, updated_at = statement_timestamp()
WHERE workspace_id = $1 AND id = $2 RETURNING version;

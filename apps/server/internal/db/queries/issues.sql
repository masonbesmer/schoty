-- name: AllocateIssueNumber :one
UPDATE project_counters SET next_number = next_number + 1
WHERE org_id = $1 AND project_id = $2 RETURNING (next_number - 1)::bigint AS issue_number;

-- name: GetProjectIssueStatus :one
SELECT initial_status, active, workflow_id, workflow_version FROM project_type_configs WHERE org_id = $1 AND project_id = $2 AND type_key = $3;

-- name: CreateIssue :one
INSERT INTO issues (org_id, project_id, number, title, type_key, status, priority, description, start_date, due_date, creator_id, parent_id)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING *;

-- name: GetIssue :one
SELECT * FROM issues WHERE org_id = $1 AND id = $2;

-- name: LockIssue :one
SELECT * FROM issues WHERE org_id = $1 AND id = $2 FOR UPDATE;

-- name: AddIssueAlias :exec
INSERT INTO issue_aliases (org_id, prefix, number, issue_id) VALUES ($1, $2, $3, $4);

-- name: ResolveIssueAlias :one
SELECT issue_id FROM issue_aliases WHERE org_id = $1 AND prefix = $2 AND number = $3;

-- name: ListIssues :many
SELECT i.* FROM issues i
WHERE i.org_id = sqlc.arg(org_id) AND i.project_id = ANY(sqlc.arg(project_ids)::uuid[])
  AND (i.deleted_at IS NOT NULL) = sqlc.arg(trashed)::boolean AND i.id > sqlc.arg(after_id)
  AND (sqlc.narg(filter_field)::uuid IS NULL OR EXISTS (
    SELECT FROM issue_field_values v
    JOIN field_bindings b ON (b.org_id,b.project_id,b.type_key,b.field_id) = (i.org_id,i.project_id,i.type_key,v.field_id)
    JOIN project_type_configs p ON (p.org_id,p.project_id,p.type_key) = (i.org_id,i.project_id,i.type_key) AND p.active
    WHERE (v.org_id,v.issue_id,v.field_id) = (i.org_id,i.id,sqlc.narg(filter_field)::uuid)
      AND CASE
        WHEN v.kind IN ('single-select','multi-select') THEN EXISTS (
          SELECT FROM issue_field_option_values o
          WHERE (o.org_id,o.issue_id,o.field_id) = (v.org_id,v.issue_id,v.field_id)
            AND o.option_id = (sqlc.arg(filter_value)::jsonb->'ids'->>0)::uuid
        )
        WHEN v.kind IN ('user','multi-user') THEN EXISTS (
          SELECT FROM issue_field_user_values u
          JOIN org_memberships m ON (m.org_id,m.user_id) = (u.org_id,u.user_id) AND m.role <> 'guest'
          JOIN users account ON account.id = u.user_id AND account.status = 'active'
          WHERE (u.org_id,u.issue_id,u.field_id) = (v.org_id,v.issue_id,v.field_id)
            AND u.user_id = (sqlc.arg(filter_value)::jsonb->'ids'->>0)::uuid
        )
        WHEN sqlc.arg(filter_operator)::text = 'eq' THEN v.value = sqlc.arg(filter_value)::jsonb
        WHEN sqlc.arg(filter_operator)::text = 'contains' THEN
          strpos(v.value->>'text', sqlc.arg(filter_value)::jsonb->>'text') > 0
        ELSE
          CASE WHEN v.kind = 'decimal' THEN
            CASE sqlc.arg(filter_operator)::text
              WHEN 'lt' THEN (v.value->>'decimal')::numeric < (sqlc.arg(filter_value)::jsonb->>'decimal')::numeric
              WHEN 'lte' THEN (v.value->>'decimal')::numeric <= (sqlc.arg(filter_value)::jsonb->>'decimal')::numeric
              WHEN 'gt' THEN (v.value->>'decimal')::numeric > (sqlc.arg(filter_value)::jsonb->>'decimal')::numeric
              WHEN 'gte' THEN (v.value->>'decimal')::numeric >= (sqlc.arg(filter_value)::jsonb->>'decimal')::numeric
            END
          WHEN v.kind = 'datetime' THEN
            CASE sqlc.arg(filter_operator)::text
              WHEN 'lt' THEN (v.value->>'dateTime')::timestamptz < (sqlc.arg(filter_value)::jsonb->>'dateTime')::timestamptz
              WHEN 'lte' THEN (v.value->>'dateTime')::timestamptz <= (sqlc.arg(filter_value)::jsonb->>'dateTime')::timestamptz
              WHEN 'gt' THEN (v.value->>'dateTime')::timestamptz > (sqlc.arg(filter_value)::jsonb->>'dateTime')::timestamptz
              WHEN 'gte' THEN (v.value->>'dateTime')::timestamptz >= (sqlc.arg(filter_value)::jsonb->>'dateTime')::timestamptz
            END
          ELSE
            CASE sqlc.arg(filter_operator)::text
              WHEN 'lt' THEN v.value < sqlc.arg(filter_value)::jsonb
              WHEN 'lte' THEN v.value <= sqlc.arg(filter_value)::jsonb
              WHEN 'gt' THEN v.value > sqlc.arg(filter_value)::jsonb
              WHEN 'gte' THEN v.value >= sqlc.arg(filter_value)::jsonb
            END
          END
      END
  ))
ORDER BY i.id LIMIT sqlc.arg(page_size);

-- name: UpdateIssue :one
UPDATE issues SET title = $3, priority = $4, description = $5, start_date = sqlc.narg(start_date),
  due_date = sqlc.narg(due_date), parent_id = sqlc.narg(parent_id), updated_at = statement_timestamp(), version = version + 1
WHERE org_id = $1 AND id = $2 RETURNING *;

-- name: MoveIssue :one
UPDATE issues SET project_id = $3, number = $4, status = $5, parent_id = NULL,
  updated_at = statement_timestamp(), version = version + 1
WHERE org_id = $1 AND id = $2 RETURNING *;

-- name: SetIssueTrashed :one
UPDATE issues SET deleted_at = CASE WHEN sqlc.arg(trashed)::boolean THEN statement_timestamp() ELSE NULL END,
  updated_at = statement_timestamp(), version = version + 1
WHERE org_id = $1 AND id = $2 RETURNING *;

-- name: ListIssueAssignments :many
SELECT a.issue_id, a.user_id
FROM issue_assignees a JOIN org_memberships m USING (org_id, user_id) JOIN users u ON u.id = a.user_id
WHERE a.org_id = $1 AND a.issue_id = ANY(sqlc.arg(issue_ids)::uuid[])
  AND m.role <> 'guest' AND u.status = 'active'
ORDER BY a.user_id;

-- name: ListIssueLabelIDs :many
SELECT issue_id, label_id FROM issue_labels
WHERE org_id = $1 AND issue_id = ANY(sqlc.arg(issue_ids)::uuid[]) ORDER BY label_id;

-- name: DeleteIssueAssignees :exec
DELETE FROM issue_assignees WHERE org_id = $1 AND issue_id = $2;

-- name: AddIssueAssignees :exec
INSERT INTO issue_assignees (org_id, issue_id, user_id)
SELECT sqlc.arg(org_id), sqlc.arg(issue_id), unnest(sqlc.arg(user_ids)::uuid[]);

-- name: DeleteIssueLabels :exec
DELETE FROM issue_labels WHERE org_id = $1 AND issue_id = $2;

-- name: AddIssueLabels :exec
INSERT INTO issue_labels (org_id, issue_id, label_id)
SELECT sqlc.arg(org_id), sqlc.arg(issue_id), unnest(sqlc.arg(label_ids)::uuid[]);

-- name: CountApplicableLabels :one
SELECT count(*) FROM labels WHERE org_id = $1 AND (project_id IS NULL OR project_id = $2)
  AND id = ANY(sqlc.arg(label_ids)::uuid[]);

-- name: ListIssueLabels :many
SELECT * FROM labels
WHERE org_id = sqlc.arg(org_id) AND id > sqlc.arg(after_id)
  AND (project_id IS NULL OR project_id = sqlc.narg(project_id))
ORDER BY id LIMIT sqlc.arg(page_size);

-- name: CreateIssueLabel :one
INSERT INTO labels (org_id, project_id, name) VALUES ($1, $2, $3) RETURNING *;

-- name: FindIssueMutationReceipt :one
SELECT * FROM issue_mutation_receipts
WHERE org_id = $1 AND actor_id = $2 AND operation = $3 AND request_key = $4;

-- name: SaveIssueMutationReceipt :exec
INSERT INTO issue_mutation_receipts (org_id, actor_id, operation, request_key, request_digest, source_project_id, issue_id, version, relation_id)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9);

-- name: GetStoredIssueAssignees :many
SELECT user_id FROM issue_assignees WHERE org_id = $1 AND issue_id = $2 ORDER BY user_id;

-- name: GetIssueLabel :one
SELECT * FROM labels WHERE org_id = $1 AND id = $2;

-- name: BumpIssueVersion :one
UPDATE issues SET version = version + 1, updated_at = statement_timestamp()
WHERE org_id = $1 AND id = $2 RETURNING version;

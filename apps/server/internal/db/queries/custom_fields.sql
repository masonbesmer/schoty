-- name: ListFieldDefinitions :many
SELECT * FROM custom_field_defs WHERE workspace_id = $1 AND id > sqlc.arg(after_id)
ORDER BY id LIMIT sqlc.arg(page_size);

-- name: GetFieldDefinition :one
SELECT * FROM custom_field_defs WHERE workspace_id = $1 AND id = $2;

-- name: CreateFieldDefinition :one
INSERT INTO custom_field_defs (workspace_id, kind, definition) VALUES ($1, $2, $3) RETURNING *;

-- name: UpdateFieldDefinition :one
UPDATE custom_field_defs SET kind = $3, definition = $4, version = version + 1
WHERE workspace_id = $1 AND id = $2 RETURNING *;

-- name: ListBindingsForField :many
SELECT * FROM field_bindings WHERE workspace_id = $1 AND field_id = $2 ORDER BY project_id, type_key LIMIT 1001;

-- name: ListValuesForField :many
SELECT sqlc.embed(v), i.project_id, i.type_key, i.version
FROM issue_field_values v JOIN issues i ON (i.workspace_id, i.id) = (v.workspace_id, v.issue_id)
WHERE v.workspace_id = $1 AND v.field_id = $2 ORDER BY v.issue_id LIMIT 1001;

-- name: ListIssueFieldValues :many
SELECT * FROM issue_field_values WHERE workspace_id = $1 AND issue_id = ANY(sqlc.arg(issue_ids)::uuid[])
ORDER BY issue_id, field_id;

-- name: SetIssueFieldValue :exec
INSERT INTO issue_field_values (workspace_id, issue_id, field_id, kind, value)
VALUES ($1, $2, $3, $4, $5)
ON CONFLICT (workspace_id, issue_id, field_id) DO UPDATE SET kind = EXCLUDED.kind, value = EXCLUDED.value;

-- name: ClearIssueFieldValue :exec
DELETE FROM issue_field_values WHERE workspace_id = $1 AND issue_id = $2 AND field_id = $3;

-- name: ListWorkspaceIssueTypes :many
SELECT * FROM workspace_issue_types WHERE workspace_id = $1 AND key > sqlc.arg(after_key)
ORDER BY key LIMIT sqlc.arg(page_size);

-- name: GetWorkspaceIssueType :one
SELECT * FROM workspace_issue_types WHERE workspace_id = $1 AND key = $2;

-- name: CreateWorkspaceIssueType :one
INSERT INTO workspace_issue_types (workspace_id, key, name, icon) VALUES ($1, $2, $3, $4) RETURNING *;

-- name: UpdateWorkspaceIssueType :one
UPDATE workspace_issue_types SET name = $3, icon = $4, version = version + 1
WHERE workspace_id = $1 AND key = $2 RETURNING *;

-- name: ListBoundProjectTypes :many
SELECT sqlc.embed(t), p.active, p.workflow_id, p.workflow_version
FROM project_type_configs p JOIN workspace_issue_types t ON (p.workspace_id, p.type_key) = (t.workspace_id, t.key)
WHERE p.workspace_id = $1 AND p.project_id = $2 ORDER BY t.key;

-- name: CountProjectTypes :one
SELECT count(*) FROM project_type_configs WHERE workspace_id = $1 AND project_id = $2;

-- name: SetProjectTypeActive :exec
INSERT INTO project_type_configs (workspace_id, project_id, type_key, active)
VALUES ($1, $2, $3, $4)
ON CONFLICT (workspace_id, project_id, type_key) DO UPDATE SET active = EXCLUDED.active;

-- name: ClearTypeFieldBindings :exec
DELETE FROM field_bindings WHERE workspace_id = $1 AND project_id = $2 AND type_key = $3;

-- name: CreateTypeFieldBinding :exec
INSERT INTO field_bindings (workspace_id, project_id, type_key, field_id, required, default_value)
VALUES ($1, $2, $3, $4, $5, $6);

-- name: ListTypeFieldBindings :many
SELECT sqlc.embed(b), sqlc.embed(d)
FROM field_bindings b JOIN custom_field_defs d ON (d.workspace_id, d.id) = (b.workspace_id, b.field_id)
WHERE b.workspace_id = $1 AND b.project_id = $2 AND (sqlc.narg(type_key)::text IS NULL OR b.type_key = sqlc.narg(type_key))
ORDER BY b.type_key, b.field_id;

-- name: HasIssueFieldFilterBinding :one
SELECT EXISTS (
  SELECT FROM field_bindings b JOIN project_type_configs p
    ON (p.workspace_id,p.project_id,p.type_key) = (b.workspace_id,b.project_id,b.type_key)
  WHERE b.workspace_id = $1 AND b.project_id = $2 AND b.field_id = $3 AND p.active
);

-- name: BumpProjectsForFieldDefinition :exec
UPDATE projects p SET version = p.version + 1
WHERE p.workspace_id = $1 AND EXISTS (
  SELECT FROM field_bindings b WHERE (b.workspace_id,b.project_id) = (p.workspace_id,p.id) AND b.field_id = $2
);

-- name: BumpProjectsForIssueType :exec
UPDATE projects p SET version = p.version + 1
WHERE p.workspace_id = $1 AND EXISTS (
  SELECT FROM project_type_configs t WHERE (t.workspace_id,t.project_id) = (p.workspace_id,p.id) AND t.type_key = $2
);

-- name: ReserveFieldOptionIDs :exec
INSERT INTO custom_field_options (workspace_id, field_id, option_id)
SELECT sqlc.arg(workspace_id), sqlc.arg(field_id), unnest(sqlc.arg(option_ids)::uuid[])
ON CONFLICT DO NOTHING;

-- name: ClearIssueFieldRefs :exec
WITH removed_options AS (
  DELETE FROM issue_field_option_values o WHERE o.workspace_id = $1 AND o.issue_id = $2 AND o.field_id = $3
)
DELETE FROM issue_field_user_values u WHERE u.workspace_id = $1 AND u.issue_id = $2 AND u.field_id = $3;

-- name: AddIssueFieldOptionRefs :exec
INSERT INTO issue_field_option_values (workspace_id, issue_id, field_id, option_id)
SELECT sqlc.arg(workspace_id), sqlc.arg(issue_id), sqlc.arg(field_id), unnest(sqlc.arg(option_ids)::uuid[]);

-- name: AddIssueFieldUserRefs :exec
INSERT INTO issue_field_user_values (workspace_id, issue_id, field_id, user_id)
SELECT sqlc.arg(workspace_id), sqlc.arg(issue_id), sqlc.arg(field_id), unnest(sqlc.arg(user_ids)::uuid[]);

-- name: ListVisibleIssueFieldValues :many
SELECT v.workspace_id, v.issue_id, v.field_id, v.kind,
  (CASE WHEN v.kind IN ('user','multi-user') THEN
    (SELECT jsonb_build_object('ids', jsonb_agg(u.user_id ORDER BY u.user_id))
      FROM issue_field_user_values u
      JOIN workspace_memberships m ON (m.workspace_id,m.user_id) = (u.workspace_id,u.user_id) AND m.role <> 'guest'
      JOIN users account ON account.id = u.user_id AND account.status = 'active'
      WHERE (u.workspace_id,u.issue_id,u.field_id) = (v.workspace_id,v.issue_id,v.field_id)
      HAVING count(*) > 0)
  ELSE v.value END)::jsonb AS value
FROM issue_field_values v
WHERE v.workspace_id = $1 AND v.issue_id = ANY(sqlc.arg(issue_ids)::uuid[])
ORDER BY v.issue_id, v.field_id;

-- name: SetMigratedFieldDefault :exec
UPDATE field_bindings SET default_value = $5
WHERE workspace_id = $1 AND project_id = $2 AND type_key = $3 AND field_id = $4;

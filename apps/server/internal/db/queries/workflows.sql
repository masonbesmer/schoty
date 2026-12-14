-- name: CreateWorkflow :one
-- A workflow whose first draft has rules starts with open transitions off (ADR 0097).
INSERT INTO workflows (workspace_id,name,draft,open_transitions) VALUES ($1,$2,$3,$4) RETURNING *;

-- name: GetWorkflow :one
SELECT * FROM workflows WHERE workspace_id=$1 AND id=$2;

-- name: ListWorkflows :many
SELECT * FROM workflows WHERE workspace_id=$1 AND id > sqlc.arg(after_id)
ORDER BY id LIMIT sqlc.arg(page_size);

-- name: SaveWorkflowDraft :one
UPDATE workflows SET name=$3, draft=$4, revision=revision+1 WHERE workspace_id=$1 AND id=$2 RETURNING *;

-- name: SetWorkflowOpenTransitions :one
UPDATE workflows SET open_transitions=$3, revision=revision+1 WHERE workspace_id=$1 AND id=$2 RETURNING *;

-- name: GetWorkflowOpenTransitions :one
SELECT open_transitions FROM workflows WHERE workspace_id=$1 AND id=$2;

-- name: ListIssueStatusChanges :many
-- Newest first (ADR 0093).
SELECT * FROM issue_status_changes WHERE workspace_id=$1 AND issue_id=$2
ORDER BY changed_at DESC, id DESC LIMIT sqlc.arg(page_size);

-- name: FinishWorkflowPublication :one
-- open_transitions is turned off when the published version brings the workflow's first rules (ADR 0097).
UPDATE workflows SET latest_version=$3, draft=NULL, open_transitions=$4, revision=revision+1 WHERE workspace_id=$1 AND id=$2 RETURNING *;

-- name: CreateWorkflowVersion :exec
INSERT INTO workflow_versions (workspace_id,workflow_id,version,definition) VALUES ($1,$2,$3,$4);

-- name: ListWorkflowVersions :many
SELECT * FROM workflow_versions WHERE workspace_id=$1 AND workflow_id=$2 AND version > sqlc.arg(after_version)
ORDER BY version LIMIT sqlc.arg(page_size);

-- name: GetWorkflowVersion :one
SELECT * FROM workflow_versions WHERE workspace_id=$1 AND workflow_id=$2 AND version=$3;

-- name: FindWorkflowReceipt :one
SELECT * FROM workflow_mutation_receipts WHERE workspace_id=$1 AND actor_id=$2 AND operation=$3 AND request_key=$4;

-- name: SaveWorkflowReceipt :exec
INSERT INTO workflow_mutation_receipts (workspace_id,actor_id,operation,request_key,digest,workflow_id,revision)
VALUES ($1,$2,$3,$4,$5,$6,$7);

-- name: ListWorkflowBindings :many
SELECT t.project_id,t.type_key,t.workflow_version,p.version AS project_version
FROM project_type_configs t JOIN projects p ON (p.workspace_id,p.id)=(t.workspace_id,t.project_id)
WHERE t.workspace_id=$1 AND t.workflow_id=$2
ORDER BY t.project_id,t.type_key LIMIT 1001;

-- name: ListWorkflowIssues :many
SELECT i.id,i.version,i.status
FROM issues i JOIN project_type_configs t ON (t.workspace_id,t.project_id,t.type_key)=(i.workspace_id,i.project_id,i.type_key)
WHERE t.workspace_id=$1 AND t.workflow_id=$2 ORDER BY i.id LIMIT 1001;

-- name: ListBindingIssues :many
SELECT id,version,status FROM issues WHERE workspace_id=$1 AND project_id=$2 AND type_key=$3 ORDER BY id LIMIT 1001;

-- name: SetBindingWorkflow :one
UPDATE project_type_configs SET workflow_id=$4,workflow_version=$5
WHERE workspace_id=$1 AND project_id=$2 AND type_key=$3
RETURNING *;

-- name: SetIssueWorkflowStatus :one
UPDATE issues SET status=$3,version=version+1,updated_at=statement_timestamp()
WHERE workspace_id=$1 AND id=$2 RETURNING *;

-- name: GetIssueWorkflowFacts :many
WITH neighbors AS (
  SELECT child.id, 'child'::text AS relation FROM issues child WHERE child.workspace_id=sqlc.arg(workspace_id) AND child.parent_id=sqlc.arg(issue_id)
  UNION ALL
  SELECT edge.to_issue_id, edge.kind FROM issue_relations edge WHERE edge.workspace_id=sqlc.arg(workspace_id) AND edge.from_issue_id=sqlc.arg(issue_id) AND edge.removed_at IS NULL
  UNION ALL
  SELECT from_issue_id, CASE kind WHEN 'blocks' THEN 'blocked-by' WHEN 'duplicates' THEN 'duplicated-by' ELSE kind END
  FROM issue_relations edge WHERE edge.workspace_id=sqlc.arg(workspace_id) AND edge.to_issue_id=sqlc.arg(issue_id) AND edge.removed_at IS NULL
)
SELECT n.relation,
  COALESCE(s.category, CASE WHEN t.workflow_id IS NULL THEN i.status ELSE '' END)::text AS category
FROM neighbors n JOIN issues i ON i.workspace_id=sqlc.arg(workspace_id) AND i.id=n.id AND i.deleted_at IS NULL
JOIN project_type_configs t ON (t.workspace_id,t.project_id,t.type_key)=(i.workspace_id,i.project_id,i.type_key)
LEFT JOIN workflow_versions v ON (v.workspace_id,v.workflow_id,v.version)=(t.workspace_id,t.workflow_id,t.workflow_version)
LEFT JOIN LATERAL jsonb_to_recordset(v.definition->'statuses') AS s(id text, category text) ON s.id=i.status
GROUP BY n.relation, COALESCE(s.category, CASE WHEN t.workflow_id IS NULL THEN i.status ELSE '' END);

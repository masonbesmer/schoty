-- name: IssueParentCycle :one
WITH RECURSIVE ancestors(id) AS (
  SELECT sqlc.arg(parent_id)::uuid
  UNION
  SELECT i.parent_id FROM issues i JOIN ancestors a ON i.id = a.id
  WHERE i.workspace_id = sqlc.arg(workspace_id) AND i.project_id = sqlc.arg(project_id) AND i.parent_id IS NOT NULL
)
SELECT EXISTS (SELECT FROM ancestors WHERE id = sqlc.arg(issue_id)::uuid);

-- name: ListDirectIssueChildren :many
SELECT * FROM issues
WHERE workspace_id = $1 AND project_id = $2 AND parent_id = sqlc.arg(parent_id) AND deleted_at IS NULL
  AND id > sqlc.arg(after_id)
ORDER BY id LIMIT sqlc.arg(page_size);

-- live_only leaves out children in the trash, which keep their parent link (trashing the parent, ADR 0016).
-- name: ListDirectIssueChildrenForDetach :many
SELECT id, type_key, status FROM issues WHERE workspace_id = $1 AND project_id = $2 AND parent_id = sqlc.arg(parent_id)
  AND (NOT sqlc.arg(live_only)::boolean OR deleted_at IS NULL)
ORDER BY id LIMIT 1001;

-- name: DetachIssueChildren :many
UPDATE issues SET parent_id = NULL, updated_at = statement_timestamp(), version = version + 1
WHERE workspace_id = $1 AND project_id = $2 AND parent_id = sqlc.arg(parent_id)
  AND (NOT sqlc.arg(live_only)::boolean OR deleted_at IS NULL)
RETURNING id, version;

-- name: IssueBlockerCycle :one
WITH RECURSIVE reachable(id) AS (
  SELECT sqlc.arg(target_id)::uuid
  UNION
  SELECT r.to_issue_id FROM issue_relations r JOIN reachable e ON r.from_issue_id = e.id
  WHERE r.workspace_id = sqlc.arg(workspace_id) AND r.kind = 'blocks' AND r.removed_at IS NULL
)
SELECT EXISTS (SELECT FROM reachable WHERE id = sqlc.arg(source_id)::uuid);

-- name: IssueRelationExists :one
SELECT EXISTS (
  SELECT FROM issue_relations
  WHERE workspace_id = $1 AND kind = $2 AND from_issue_id = $3 AND to_issue_id = $4 AND removed_at IS NULL
);

-- name: CreateIssueRelation :one
INSERT INTO issue_relations (workspace_id, kind, from_issue_id, to_issue_id)
VALUES ($1, $2, $3, $4)
ON CONFLICT (workspace_id, kind, from_issue_id, to_issue_id) WHERE removed_at IS NULL DO NOTHING
RETURNING *;

-- name: GetIssueRelation :one
SELECT * FROM issue_relations WHERE workspace_id = $1 AND id = $2;

-- name: RemoveIssueRelation :exec
UPDATE issue_relations SET removed_at = statement_timestamp()
WHERE workspace_id = $1 AND id = $2 AND removed_at IS NULL;

-- name: ListVisibleIssueRelations :many
WITH edges AS (
  SELECT r.id, r.kind, r.to_issue_id AS other_id, false AS inverse
  FROM issue_relations r
  WHERE r.workspace_id = sqlc.arg(workspace_id) AND r.from_issue_id = sqlc.arg(issue_id)
    AND r.removed_at IS NULL AND r.id > sqlc.arg(after_id)
  UNION ALL
  SELECT r.id, r.kind, r.from_issue_id, true
  FROM issue_relations r
  WHERE r.workspace_id = sqlc.arg(workspace_id) AND r.to_issue_id = sqlc.arg(issue_id)
    AND r.removed_at IS NULL AND r.id > sqlc.arg(after_id)
)
SELECT e.id, e.kind, e.inverse, i.id AS issue_id, i.project_id, i.title, i.number
FROM edges e JOIN issues i ON i.workspace_id = sqlc.arg(workspace_id) AND i.id = e.other_id
WHERE i.deleted_at IS NULL AND i.project_id = ANY(sqlc.arg(readable_project_ids)::uuid[])
ORDER BY e.id LIMIT sqlc.arg(page_size);

-- name: GetRelationDeliveryScope :one
SELECT r.removed_at, a.project_id AS from_project_id, b.project_id AS to_project_id
FROM issue_relations r
JOIN issues a ON (a.workspace_id,a.id) = (r.workspace_id,r.from_issue_id)
JOIN issues b ON (b.workspace_id,b.id) = (r.workspace_id,r.to_issue_id)
WHERE r.workspace_id = $1 AND r.id = $2 AND a.deleted_at IS NULL AND b.deleted_at IS NULL;

-- name: ListOpenIssueBlockers :many
-- The projects of live, open (not done or canceled) blockers of each issue; the caller keeps
-- the readable ones (ADR 0074). Categories as in GetIssueWorkflowFacts.
SELECT DISTINCT r.to_issue_id AS issue_id, b.project_id
FROM issue_relations r
JOIN issues b ON b.workspace_id = r.workspace_id AND b.id = r.from_issue_id AND b.deleted_at IS NULL
JOIN project_type_configs t ON (t.workspace_id,t.project_id,t.type_key) = (b.workspace_id,b.project_id,b.type_key)
LEFT JOIN workflow_versions v ON (v.workspace_id,v.workflow_id,v.version) = (t.workspace_id,t.workflow_id,t.workflow_version)
LEFT JOIN LATERAL jsonb_to_recordset(v.definition->'statuses') AS s(id text, category text) ON s.id = b.status
WHERE r.workspace_id = sqlc.arg(workspace_id) AND r.to_issue_id = ANY(sqlc.arg(issue_ids)::uuid[])
  AND r.kind = 'blocks' AND r.removed_at IS NULL
  AND COALESCE(s.category, CASE WHEN t.workflow_id IS NULL THEN b.status ELSE '' END) NOT IN ('done', 'canceled');

-- name: CountIssueChildren :many
SELECT parent_id::uuid AS parent_id, count(*)::int AS total,
  (count(*) FILTER (WHERE schoty_status_category(workspace_id,project_id,type_key,status)='done'))::int AS done
FROM issues
WHERE workspace_id=$1 AND parent_id=ANY(sqlc.arg(parent_ids)::uuid[]) AND deleted_at IS NULL AND project_id=ANY(sqlc.arg(project_ids)::uuid[])
GROUP BY parent_id;

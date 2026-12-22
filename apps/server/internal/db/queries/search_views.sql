-- name: SearchWorkspace :many
WITH request AS (
  SELECT sqlc.arg(workspace_id)::uuid AS workspace, sqlc.arg(project_ids)::uuid[] AS projects,
    lower(sqlc.arg(search_term)::text) AS text, websearch_to_tsquery('simple',sqlc.arg(search_term)::text) AS terms,
    '%'||replace(replace(replace(lower(sqlc.arg(search_term)::text),'!','!!'),'%','!%'),'_','!_')||'%' AS pattern,
    sqlc.arg(search_kind)::text AS kind, sqlc.arg(include_workspace_labels)::boolean AS workspace_labels,
    sqlc.arg(include_people)::boolean AS people
), issue_ids AS (
  SELECT i.id
  FROM request r JOIN issues i ON i.workspace_id=r.workspace AND i.project_id=ANY(r.projects) AND i.deleted_at IS NULL
  WHERE r.kind IN ('','issue') AND (schoty_issue_search(i.title,i.search_text) @@ r.terms OR
    (strpos(r.text,' ')=0 AND lower(i.title) % r.text) OR lower(i.title) LIKE r.pattern ESCAPE '!')
  UNION
  SELECT i.id
  FROM request r JOIN projects p ON p.workspace_id=r.workspace AND p.id=ANY(r.projects) AND p.key=upper(split_part(r.text,'-',1))
  JOIN issues i ON (i.workspace_id,i.project_id)=(p.workspace_id,p.id) AND i.deleted_at IS NULL
    AND i.number=CASE WHEN pg_input_is_valid(split_part(r.text,'-',2),'bigint') THEN split_part(r.text,'-',2)::bigint END
  WHERE r.kind IN ('','issue') AND lower(p.key||'-'||i.number)=r.text
  UNION
  -- The text of a live comment (ADR 0110) finds its issue, in the same readable projects.
  SELECT i.id
  FROM request r JOIN issue_comments c ON c.workspace_id=r.workspace AND c.deleted_at IS NULL
    AND to_tsvector('simple',schoty_document_text(c.body)) @@ r.terms
  JOIN issues i ON (i.workspace_id,i.id)=(c.workspace_id,c.issue_id) AND i.project_id=ANY(r.projects) AND i.deleted_at IS NULL
  WHERE r.kind IN ('','issue')
  UNION
  -- A bare issue number ("17" or "#17") finds that number in every readable project.
  SELECT i.id
  FROM request r JOIN issues i ON i.workspace_id=r.workspace AND i.project_id=ANY(r.projects) AND i.deleted_at IS NULL
    AND i.number=CASE WHEN ltrim(r.text,'#') ~ '^[0-9]{1,18}$' THEN ltrim(r.text,'#')::bigint END
  WHERE r.kind IN ('','issue')
), matches AS MATERIALIZED (
  SELECT i.id,'issue'::text AS kind,i.title AS name,i.project_id,p.name AS project_name,p.key||'-'||i.number AS issue_key,
    (CASE WHEN lower(p.key||'-'||i.number)=r.text THEN 100000 WHEN i.number::text=ltrim(r.text,'#') THEN 50000 ELSE 0 END +
      (ts_rank_cd(schoty_issue_search(i.title,i.search_text),r.terms)*1000)::int +
      (similarity(lower(i.title),r.text)*1000)::int)::int AS score
  FROM request r JOIN issues i ON i.workspace_id=r.workspace
  JOIN issue_ids found ON found.id=i.id
  JOIN projects p ON (p.workspace_id,p.id)=(i.workspace_id,i.project_id)
  UNION ALL
  SELECT p.id,'project',p.name,p.id,'',p.key,(similarity(lower(p.name),r.text)*1000)::int
  FROM request r JOIN projects p ON p.workspace_id=r.workspace AND p.id=ANY(r.projects)
  WHERE r.kind IN ('','project') AND (lower(p.key)=r.text OR lower(p.name)%r.text OR lower(p.name) LIKE r.pattern ESCAPE '!')
  UNION ALL
  SELECT l.id,'label',l.name,l.project_id,p.name,'',(similarity(lower(l.name),r.text)*1000)::int
  FROM request r JOIN labels l ON l.workspace_id=r.workspace AND (l.project_id=ANY(r.projects) OR l.project_id IS NULL AND r.workspace_labels)
  LEFT JOIN projects p ON (p.workspace_id,p.id)=(l.workspace_id,l.project_id)
  WHERE r.kind IN ('','label') AND (lower(l.name)%r.text OR lower(l.name) LIKE r.pattern ESCAPE '!')
  UNION ALL
  SELECT account.id,'user',account.display_name,NULL,'','',(similarity(lower(account.display_name),r.text)*1000)::int
  FROM request r JOIN workspace_memberships member ON member.workspace_id=r.workspace AND member.role<>'guest'
  JOIN users account ON account.id=member.user_id AND account.status='active'
  WHERE r.people AND r.kind IN ('','user') AND (lower(account.display_name)%r.text OR lower(account.display_name) LIKE r.pattern ESCAPE '!')
    AND EXISTS (
      SELECT FROM projects allowed WHERE allowed.workspace_id=r.workspace AND allowed.id=ANY(r.projects)
      AND CASE WHEN EXISTS (SELECT FROM plugin_installs pi WHERE pi.workspace_id=r.workspace AND pi.user_id=member.user_id)
        -- A plugin's service identity reaches only projects granted to it directly (ADR 0053).
        THEN EXISTS (SELECT FROM project_grants g WHERE g.workspace_id=r.workspace AND g.project_id=allowed.id
          AND g.user_id=member.user_id AND g.role IN ('viewer','contributor'))
        ELSE (member.role IN ('owner','admin') OR allowed.visibility='workspace'
        OR EXISTS (SELECT FROM project_grants g WHERE g.workspace_id=r.workspace AND g.project_id=allowed.id AND g.user_id=member.user_id)
        )
      END
    )
), page AS (
  SELECT * FROM matches m
  WHERE NOT sqlc.arg(has_cursor)::boolean OR m.score<sqlc.arg(after_score)::int
    OR m.score=sqlc.arg(after_score)::int AND (m.kind,m.id)>(sqlc.arg(after_kind)::text,sqlc.arg(after_id)::uuid)
  ORDER BY m.score DESC,m.kind,m.id LIMIT sqlc.arg(page_size)
)
SELECT COALESCE(p.id,'00000000-0000-0000-0000-000000000000')::uuid AS id,
  COALESCE(p.kind,'')::text AS kind, COALESCE(p.name,'')::text AS name,
  COALESCE(p.project_id,'00000000-0000-0000-0000-000000000000')::uuid AS project_id,
  COALESCE(p.project_name,'')::text AS project_name, COALESCE(p.issue_key,'')::text AS issue_key,
  COALESCE(p.score,0)::int AS score, n.total
FROM (SELECT count(*) AS total FROM matches) n LEFT JOIN page p ON true
ORDER BY p.score DESC,p.kind,p.id;

-- name: GetIssueQueryRows :many
SELECT * FROM issues WHERE workspace_id=$1 AND id=ANY(sqlc.arg(issue_ids)::uuid[]);

-- name: GetFilterLabel :one
SELECT * FROM labels WHERE workspace_id=$1 AND id=$2;

-- name: ListReadableFieldBindings :many
SELECT DISTINCT b.project_id
FROM field_bindings b JOIN project_type_configs t USING (workspace_id,project_id,type_key)
WHERE b.workspace_id=$1 AND b.field_id=$2 AND t.active;

-- name: GetView :one
SELECT * FROM saved_views WHERE workspace_id=$1 AND id=$2;

-- name: ScanViews :many
SELECT * FROM saved_views WHERE workspace_id=$1 AND id>sqlc.arg(after_id) AND deleted_at IS NULL AND owner_id IS NOT NULL
ORDER BY id LIMIT 100;

-- name: CreateView :one
INSERT INTO saved_views (workspace_id,name,owner_id,scope,project_id,query,display)
VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *;

-- name: UpdateView :one
UPDATE saved_views SET name=$3,scope=$4,project_id=$5,query=$6,display=$7,version=version+1
WHERE workspace_id=$1 AND id=$2 RETURNING *;

-- name: DeleteView :one
UPDATE saved_views SET deleted_at=statement_timestamp(),version=version+1 WHERE workspace_id=$1 AND id=$2 RETURNING *;

-- name: FindViewReceipt :one
SELECT * FROM view_creation_receipts WHERE workspace_id=$1 AND actor_id=$2 AND request_key=$3;

-- name: SaveViewReceipt :exec
INSERT INTO view_creation_receipts (workspace_id,actor_id,request_key,digest,view_id,version) VALUES ($1,$2,$3,$4,$5,$6);

-- name: UpdateViewDisplay :one
UPDATE saved_views SET display=$3,version=version+1 WHERE workspace_id=$1 AND id=$2 RETURNING *;

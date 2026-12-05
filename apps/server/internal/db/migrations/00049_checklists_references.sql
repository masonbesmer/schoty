-- +goose Up
-- V8-1 checklist progress and issue references (ADR 0060).

-- Task items of a document, nested ones included; done counts those whose attrs.checked is
-- JSON true. Walks only `content`, like schoty_document_text; malformed nodes count nothing.
-- +goose StatementBegin
CREATE FUNCTION schoty_checklist(doc jsonb, done boolean) RETURNS integer
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog AS $$
  WITH RECURSIVE nodes(node) AS (
    SELECT doc
    UNION ALL
    SELECT child FROM nodes n, LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(n.node->'content')='array' THEN n.node->'content' ELSE '[]'::jsonb END
    ) AS child
  )
  SELECT count(*)::integer FROM nodes
  WHERE node->>'type'='taskItem' AND (NOT done OR node->'attrs'->'checked'='true'::jsonb);
$$;
-- +goose StatementEnd

-- Generated, so every write of a description (and the backfill) maintains them in the same statement.
ALTER TABLE issues
  ADD COLUMN checklist_total integer NOT NULL GENERATED ALWAYS AS (schoty_checklist(description, false)) STORED,
  ADD COLUMN checklist_done integer NOT NULL GENERATED ALWAYS AS (schoty_checklist(description, true)) STORED;

-- issueRef targets of a description (comment_id NULL) or a comment. Both ends are issues of
-- the same organization by composite keys. The application replaces a document's rows when
-- it writes the document; deleting a comment deletes its rows.
CREATE TABLE issue_references (
  org_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT uuidv7(),
  source_issue_id uuid NOT NULL,
  source_comment_id uuid,
  target_issue_id uuid NOT NULL,
  PRIMARY KEY (org_id, id),
  UNIQUE NULLS NOT DISTINCT (org_id, source_issue_id, source_comment_id, target_issue_id),
  CHECK (source_issue_id <> target_issue_id),
  FOREIGN KEY (org_id, source_issue_id) REFERENCES issues (org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, source_issue_id, source_comment_id) REFERENCES issue_comments (org_id, issue_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, target_issue_id) REFERENCES issues (org_id, id) ON DELETE CASCADE
);
CREATE INDEX issue_references_target ON issue_references (org_id, target_issue_id, id);

-- issueRef ids of a document (unchecked text).
-- +goose StatementBegin
CREATE FUNCTION schoty_issue_ref_ids(doc jsonb) RETURNS SETOF text
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog AS $$
  WITH RECURSIVE nodes(node) AS (
    SELECT doc
    UNION ALL
    SELECT child FROM nodes n, LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(n.node->'content')='array' THEN n.node->'content' ELSE '[]'::jsonb END
    ) AS child
  )
  SELECT node->'attrs'->>'id' FROM nodes WHERE node->>'type'='issueRef';
$$;
-- +goose StatementEnd

-- Indexes an organization's descriptions and live comments (targets in the same organization;
-- unknown or malformed ids, duplicates and self-references left out), oldest written source
-- first so ids (uuidv7) order references by when their document was last written. Used by
-- this backfill and after an organization import; existing rows are kept.
-- +goose StatementBegin
CREATE FUNCTION schoty_index_issue_references(scope_org uuid) RETURNS void
LANGUAGE sql SET search_path = pg_catalog, public AS $$
  INSERT INTO issue_references (org_id, source_issue_id, source_comment_id, target_issue_id)
  SELECT org_id, source_issue_id, source_comment_id, target_issue_id FROM (
    SELECT DISTINCT ON (s.issue_id, s.comment_id, t.id)
      s.org_id, s.issue_id AS source_issue_id, s.comment_id AS source_comment_id, t.id AS target_issue_id, s.written_at
    FROM (
      SELECT org_id, id AS issue_id, NULL::uuid AS comment_id, description AS doc, updated_at AS written_at FROM issues WHERE org_id = scope_org
      UNION ALL
      SELECT org_id, issue_id, id, body, updated_at FROM issue_comments WHERE org_id = scope_org AND deleted_at IS NULL AND body IS NOT NULL
    ) s
    CROSS JOIN LATERAL schoty_issue_ref_ids(s.doc) AS r(id)
    JOIN issues t ON t.org_id = s.org_id AND t.id::text = r.id
    WHERE t.id <> s.issue_id
  ) refs ORDER BY written_at, source_issue_id, source_comment_id NULLS FIRST, target_issue_id
  ON CONFLICT DO NOTHING;
$$;
-- +goose StatementEnd
SELECT schoty_index_issue_references(id) FROM organizations;

ALTER TABLE issue_references ENABLE ROW LEVEL SECURITY;
ALTER TABLE issue_references FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON issue_references TO schoty_app
  USING (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid);
GRANT SELECT, INSERT, DELETE ON issue_references TO schoty_app;

-- +goose Down
DROP TABLE issue_references;
ALTER TABLE issues DROP COLUMN checklist_done, DROP COLUMN checklist_total;
DROP FUNCTION schoty_index_issue_references(uuid);
DROP FUNCTION schoty_issue_ref_ids(jsonb);
DROP FUNCTION schoty_checklist(jsonb, boolean);

-- +goose Up
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Only authored text nodes are indexed. Labels on mentions, issue references,
-- images, and links never enter the index or snippets.
-- +goose StatementBegin
CREATE FUNCTION schoty_document_text(doc jsonb) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog AS $$
  WITH RECURSIVE nodes(node, position) AS (
    SELECT doc, ARRAY[]::bigint[]
    UNION ALL
    SELECT child.value, n.position || child.ordinality
    FROM nodes n, LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(n.node->'content')='array' THEN n.node->'content' ELSE '[]'::jsonb END
    ) WITH ORDINALITY AS child(value, ordinality)
  )
  SELECT COALESCE(string_agg(node->>'text', ' ' ORDER BY position), '')
  FROM nodes WHERE node->>'type'='text';
$$;
-- +goose StatementEnd

ALTER TABLE issues ADD COLUMN search_text text GENERATED ALWAYS AS (schoty_document_text(description)) STORED;
-- +goose StatementBegin
CREATE FUNCTION schoty_issue_search(title text, body text) RETURNS tsvector
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog AS $$
  SELECT setweight(to_tsvector('simple', title), 'A') || setweight(to_tsvector('simple', body), 'B');
$$;
-- +goose StatementEnd
CREATE INDEX issues_search_vector ON issues USING gin (schoty_issue_search(title,search_text)) WHERE deleted_at IS NULL;
CREATE INDEX issues_title_trgm ON issues USING gin (lower(title) gin_trgm_ops) WHERE deleted_at IS NULL;
CREATE INDEX projects_name_trgm ON projects USING gin (lower(name) gin_trgm_ops);
CREATE INDEX labels_name_trgm ON labels USING gin (lower(name) gin_trgm_ops);
CREATE INDEX users_display_name_trgm ON users USING gin (lower(display_name) gin_trgm_ops) WHERE status='active';

-- +goose StatementBegin
CREATE FUNCTION schoty_issue_matches_custom(scope_org uuid, scope_issue uuid, scope_project uuid, scope_type text,
  target_field uuid, operation text, operand jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT CASE WHEN EXISTS (
    SELECT FROM field_bindings b JOIN project_type_configs t USING (org_id,project_id,type_key)
    WHERE (b.org_id,b.project_id,b.type_key,b.field_id)=(scope_org,scope_project,scope_type,target_field) AND t.active
  ) THEN EXISTS (
    SELECT FROM issue_field_values v
    JOIN field_bindings b ON (b.org_id,b.project_id,b.type_key,b.field_id) = (scope_org,scope_project,scope_type,v.field_id)
    JOIN project_type_configs p ON (p.org_id,p.project_id,p.type_key) = (scope_org,scope_project,scope_type) AND p.active
    WHERE (v.org_id,v.issue_id,v.field_id) = (scope_org,scope_issue,target_field)
      AND CASE
        WHEN v.kind IN ('single-select','multi-select') THEN EXISTS (
          SELECT FROM issue_field_option_values o
          WHERE (o.org_id,o.issue_id,o.field_id) = (v.org_id,v.issue_id,v.field_id)
            AND o.option_id = (operand->'ids'->>0)::uuid
        )
        WHEN v.kind IN ('user','multi-user') THEN EXISTS (
          SELECT FROM issue_field_user_values u
          JOIN org_memberships m ON (m.org_id,m.user_id) = (u.org_id,u.user_id) AND m.role <> 'guest'
          JOIN users account ON account.id = u.user_id AND account.status = 'active'
          WHERE (u.org_id,u.issue_id,u.field_id) = (v.org_id,v.issue_id,v.field_id)
            AND u.user_id = (operand->'ids'->>0)::uuid
        )
        WHEN operation = 'eq' THEN v.value = operand
        WHEN operation = 'contains' THEN
          strpos(v.value->>'text', operand->>'text') > 0
        ELSE
          CASE WHEN v.kind = 'decimal' THEN
            CASE operation
              WHEN 'lt' THEN (v.value->>'decimal')::numeric < (operand->>'decimal')::numeric
              WHEN 'lte' THEN (v.value->>'decimal')::numeric <= (operand->>'decimal')::numeric
              WHEN 'gt' THEN (v.value->>'decimal')::numeric > (operand->>'decimal')::numeric
              WHEN 'gte' THEN (v.value->>'decimal')::numeric >= (operand->>'decimal')::numeric
            END
          WHEN v.kind = 'datetime' THEN
            CASE operation
              WHEN 'lt' THEN (v.value->>'dateTime')::timestamptz < (operand->>'dateTime')::timestamptz
              WHEN 'lte' THEN (v.value->>'dateTime')::timestamptz <= (operand->>'dateTime')::timestamptz
              WHEN 'gt' THEN (v.value->>'dateTime')::timestamptz > (operand->>'dateTime')::timestamptz
              WHEN 'gte' THEN (v.value->>'dateTime')::timestamptz >= (operand->>'dateTime')::timestamptz
            END
          ELSE
            CASE operation
              WHEN 'lt' THEN v.value < operand
              WHEN 'lte' THEN v.value <= operand
              WHEN 'gt' THEN v.value > operand
              WHEN 'gte' THEN v.value >= operand
            END
          END
      END
  ) END;
$$;
-- +goose StatementEnd

ALTER TABLE saved_views
  ADD COLUMN owner_id uuid REFERENCES users (id),
  ADD COLUMN scope text NOT NULL DEFAULT 'personal' CHECK (scope IN ('personal','team','project','organization')),
  ADD COLUMN team_id uuid,
  ADD COLUMN project_id uuid,
  ADD COLUMN query jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(query)='object'),
  ADD COLUMN deleted_at timestamptz,
  ADD FOREIGN KEY (org_id,team_id) REFERENCES teams (org_id,id),
  ADD FOREIGN KEY (org_id,project_id) REFERENCES projects (org_id,id),
  ADD CHECK ((scope='team')=(team_id IS NOT NULL) AND (scope='project')=(project_id IS NOT NULL));
CREATE INDEX saved_views_active_page ON saved_views (org_id,id) WHERE deleted_at IS NULL AND owner_id IS NOT NULL;

CREATE TABLE view_creation_receipts (
  org_id uuid NOT NULL,
  actor_id uuid NOT NULL REFERENCES users (id),
  request_key text NOT NULL,
  digest bytea NOT NULL CHECK (length(digest)=32),
  view_id uuid NOT NULL,
  version bigint NOT NULL,
  PRIMARY KEY (org_id,actor_id,request_key),
  FOREIGN KEY (org_id,view_id) REFERENCES saved_views (org_id,id)
);
ALTER TABLE view_creation_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE view_creation_receipts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON view_creation_receipts TO schoty_app
  USING (org_id=NULLIF(current_setting('schoty.org_id',true),'')::uuid)
  WITH CHECK (org_id=NULLIF(current_setting('schoty.org_id',true),'')::uuid);
GRANT SELECT, INSERT ON view_creation_receipts TO schoty_app;

-- +goose Down
DROP TABLE view_creation_receipts;
DROP INDEX saved_views_active_page;
ALTER TABLE saved_views DROP COLUMN owner_id, DROP COLUMN scope, DROP COLUMN team_id,
  DROP COLUMN project_id, DROP COLUMN query, DROP COLUMN deleted_at;
DROP FUNCTION schoty_issue_matches_custom(uuid,uuid,uuid,text,uuid,text,jsonb);
DROP INDEX users_display_name_trgm, labels_name_trgm, projects_name_trgm, issues_title_trgm, issues_search_vector;
ALTER TABLE issues DROP COLUMN search_text;
DROP FUNCTION schoty_issue_search(text,text);
DROP FUNCTION schoty_document_text(jsonb);

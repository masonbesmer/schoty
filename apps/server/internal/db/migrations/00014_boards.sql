-- +goose Up
ALTER TABLE saved_views ADD COLUMN board_version bigint NOT NULL DEFAULT 1;

CREATE TABLE board_columns (
  org_id uuid NOT NULL,
  view_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT uuidv7(),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  position integer NOT NULL CHECK (position BETWEEN 0 AND 49),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, view_id, id),
  FOREIGN KEY (org_id, view_id) REFERENCES saved_views (org_id, id)
);
CREATE INDEX board_columns_view ON board_columns (org_id, view_id, position, id);

CREATE TABLE column_status_mappings (
  org_id uuid NOT NULL,
  view_id uuid NOT NULL,
  column_id uuid NOT NULL,
  project_id uuid NOT NULL,
  type_key text NOT NULL,
  status text NOT NULL CHECK (status ~ '^[a-z][a-z0-9-]{0,39}$'),
  is_default boolean NOT NULL DEFAULT false,
  PRIMARY KEY (org_id, view_id, project_id, type_key, status),
  FOREIGN KEY (org_id, view_id, column_id) REFERENCES board_columns (org_id, view_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, project_id) REFERENCES projects (org_id, id)
);
CREATE UNIQUE INDEX column_status_default ON column_status_mappings (org_id, column_id, project_id, type_key) WHERE is_default;
CREATE INDEX column_status_column ON column_status_mappings (org_id, column_id);
CREATE INDEX column_status_binding ON column_status_mappings (org_id, project_id, type_key, status);

ALTER TABLE board_ranks ADD COLUMN column_id uuid,
  DROP CONSTRAINT board_ranks_view_id_rank_key,
  ADD CONSTRAINT board_ranks_column_rank UNIQUE NULLS NOT DISTINCT (view_id, column_id, rank),
  ADD CONSTRAINT board_ranks_column FOREIGN KEY (org_id, view_id, column_id)
    REFERENCES board_columns (org_id, view_id, id) ON DELETE CASCADE;

-- +goose StatementBegin
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['board_columns','column_status_mappings'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I TO schoty_app
      USING (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)
      WITH CHECK (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)$p$, t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO schoty_app', t);
  END LOOP;
END $$;
-- +goose StatementEnd

-- +goose Down
DELETE FROM board_ranks WHERE column_id IS NOT NULL;
ALTER TABLE board_ranks DROP CONSTRAINT board_ranks_column, DROP CONSTRAINT board_ranks_column_rank,
  DROP COLUMN column_id, ADD CONSTRAINT board_ranks_view_id_rank_key UNIQUE (view_id, rank);
DROP TABLE column_status_mappings, board_columns;
ALTER TABLE saved_views DROP COLUMN board_version;

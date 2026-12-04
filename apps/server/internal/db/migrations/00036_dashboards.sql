-- +goose Up
-- V5-2 dashboards (ADR 0050): scoped like saved views (personal, project, organization), an ordered
-- widget list validated by the server (at most 24; widgets refer to saved views by id).
-- Deletion is soft so event delivery can still check the scope.
CREATE TABLE dashboards (
  org_id uuid NOT NULL REFERENCES organizations (id),
  id uuid NOT NULL DEFAULT uuidv7(),
  owner_id uuid NOT NULL REFERENCES users (id),
  scope text NOT NULL CHECK (scope IN ('personal', 'project', 'organization')),
  project_id uuid,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  widgets jsonb NOT NULL DEFAULT '[]'
    CHECK (CASE WHEN jsonb_typeof(widgets) = 'array' THEN jsonb_array_length(widgets) <= 24 ELSE false END),
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  PRIMARY KEY (id),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, project_id) REFERENCES projects (org_id, id),
  CHECK ((scope = 'project') = (project_id IS NOT NULL))
);
CREATE INDEX dashboards_active_page ON dashboards (org_id, id) WHERE deleted_at IS NULL;
ALTER TABLE dashboards ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboards FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dashboards TO schoty_app
  USING (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON dashboards TO schoty_app;

-- +goose Down
DROP TABLE dashboards;

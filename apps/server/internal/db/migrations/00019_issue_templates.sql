-- +goose Up
-- Issue templates (V2-1, ADR 0034). A template stores requested values, not
-- references the database keeps alive: labels, assignees and field values are
-- validated by the normal issue create path every time the template is used.
CREATE TABLE issue_templates (
  org_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT uuidv7(),
  project_id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  type_key text NOT NULL CHECK (type_key ~ '^[a-z][a-z0-9-]{0,39}$'),
  title text NOT NULL DEFAULT '' CHECK (length(title) <= 500),
  description jsonb,
  priority text NOT NULL DEFAULT 'none' CHECK (priority IN ('none', 'low', 'medium', 'high', 'urgent')),
  assignee_ids uuid[] NOT NULL DEFAULT '{}' CHECK (cardinality(assignee_ids) <= 50),
  label_ids uuid[] NOT NULL DEFAULT '{}' CHECK (cardinality(label_ids) <= 50),
  custom_fields jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(custom_fields) = 'array'),
  start_offset_days integer CHECK (start_offset_days BETWEEN 0 AND 3650),
  due_offset_days integer CHECK (due_offset_days BETWEEN 0 AND 3650),
  version bigint NOT NULL DEFAULT 1,
  created_by uuid NOT NULL REFERENCES users (id),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, project_id) REFERENCES projects (org_id, id)
);
CREATE INDEX issue_templates_by_project ON issue_templates (org_id, project_id, id);

ALTER TABLE issue_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE issue_templates FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON issue_templates TO schoty_app
  USING (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON issue_templates TO schoty_app;

-- +goose Down
DROP TABLE issue_templates;

-- +goose Up
CREATE TABLE issue_types (
  key text PRIMARY KEY,
  name text NOT NULL
);
INSERT INTO issue_types VALUES ('task', 'Task'), ('bug', 'Bug'), ('story', 'Story'), ('epic', 'Epic');
GRANT SELECT ON issue_types TO schoty_app;

CREATE TABLE project_type_configs (
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  type_key text NOT NULL REFERENCES issue_types (key),
  initial_status text NOT NULL DEFAULT 'backlog' CHECK (initial_status = 'backlog'),
  PRIMARY KEY (org_id, project_id, type_key),
  FOREIGN KEY (org_id, project_id) REFERENCES projects (org_id, id)
);

-- Backfill projects and issues created under the Phase 0 schema.
ALTER TABLE projects NO FORCE ROW LEVEL SECURITY;
ALTER TABLE issues NO FORCE ROW LEVEL SECURITY;
ALTER TABLE project_counters NO FORCE ROW LEVEL SECURITY;
INSERT INTO project_type_configs (org_id, project_id, type_key)
SELECT p.org_id, p.id, t.key FROM projects p CROSS JOIN issue_types t;
INSERT INTO project_counters (org_id, project_id, next_number)
SELECT p.org_id, p.id, COALESCE(max(i.number), 0) + 1
FROM projects p LEFT JOIN issues i ON (i.org_id, i.project_id) = (p.org_id, p.id)
GROUP BY p.org_id, p.id
ON CONFLICT (project_id) DO UPDATE
SET next_number = greatest(project_counters.next_number, EXCLUDED.next_number);

-- The trigger keeps both bootstrap and ordinary project creation on the same defaults.
-- +goose StatementBegin
CREATE FUNCTION seed_project_issue_types() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO project_type_configs (org_id, project_id, type_key)
  SELECT NEW.org_id, NEW.id, key FROM issue_types;
  RETURN NEW;
END;
$$;
-- +goose StatementEnd
CREATE TRIGGER project_issue_types AFTER INSERT ON projects
FOR EACH ROW EXECUTE FUNCTION seed_project_issue_types();

ALTER TABLE issues
  ADD COLUMN type_key text NOT NULL DEFAULT 'task',
  ADD COLUMN status text NOT NULL DEFAULT 'backlog' CHECK (status = 'backlog'),
  ADD COLUMN priority text NOT NULL DEFAULT 'none' CHECK (priority IN ('none', 'low', 'medium', 'high', 'urgent')),
  ADD COLUMN description jsonb NOT NULL DEFAULT '{"type":"doc","schemaVersion":1,"content":[]}',
  ADD COLUMN start_date date,
  ADD COLUMN due_date date,
  ADD COLUMN creator_id uuid REFERENCES users (id),
  ADD CONSTRAINT issue_project_type FOREIGN KEY (org_id, project_id, type_key)
    REFERENCES project_type_configs (org_id, project_id, type_key),
  ADD CONSTRAINT issue_date_order CHECK (start_date <= due_date),
  ADD CONSTRAINT issue_number_positive CHECK (number > 0);

CREATE TABLE issue_aliases (
  org_id uuid NOT NULL,
  prefix text NOT NULL,
  number bigint NOT NULL CHECK (number > 0),
  issue_id uuid NOT NULL,
  PRIMARY KEY (org_id, prefix, number),
  FOREIGN KEY (org_id, issue_id) REFERENCES issues (org_id, id) ON DELETE RESTRICT
);
INSERT INTO issue_aliases (org_id, prefix, number, issue_id)
SELECT i.org_id, p.key, i.number, i.id
FROM issues i JOIN projects p ON (p.org_id, p.id) = (i.org_id, i.project_id);
ALTER TABLE projects FORCE ROW LEVEL SECURITY;
ALTER TABLE issues FORCE ROW LEVEL SECURITY;
ALTER TABLE project_counters FORCE ROW LEVEL SECURITY;

CREATE TABLE issue_assignees (
  org_id uuid NOT NULL,
  issue_id uuid NOT NULL,
  user_id uuid NOT NULL,
  PRIMARY KEY (org_id, issue_id, user_id),
  FOREIGN KEY (org_id, issue_id) REFERENCES issues (org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, user_id) REFERENCES org_memberships (org_id, user_id) ON DELETE CASCADE
);
CREATE INDEX issue_assignees_by_user ON issue_assignees (org_id, user_id, issue_id);

CREATE TABLE labels (
  org_id uuid NOT NULL REFERENCES organizations (id),
  id uuid NOT NULL DEFAULT uuidv7(),
  project_id uuid,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, project_id) REFERENCES projects (org_id, id)
);
CREATE UNIQUE INDEX labels_scope_name ON labels (org_id, project_id, lower(name)) NULLS NOT DISTINCT;
CREATE TABLE issue_labels (
  org_id uuid NOT NULL,
  issue_id uuid NOT NULL,
  label_id uuid NOT NULL,
  PRIMARY KEY (org_id, issue_id, label_id),
  FOREIGN KEY (org_id, issue_id) REFERENCES issues (org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, label_id) REFERENCES labels (org_id, id)
);

CREATE TABLE issue_mutation_receipts (
  org_id uuid NOT NULL,
  actor_id uuid NOT NULL REFERENCES users (id),
  operation text NOT NULL,
  request_key text NOT NULL CHECK (length(request_key) BETWEEN 1 AND 128),
  request_digest bytea NOT NULL CHECK (length(request_digest) = 32),
  source_project_id uuid NOT NULL,
  issue_id uuid NOT NULL,
  version bigint NOT NULL CHECK (version > 0),
  PRIMARY KEY (org_id, actor_id, operation, request_key),
  FOREIGN KEY (org_id, source_project_id) REFERENCES projects (org_id, id),
  FOREIGN KEY (org_id, issue_id) REFERENCES issues (org_id, id)
);
CREATE INDEX issues_project_page ON issues (org_id, project_id, (deleted_at IS NOT NULL), id);
CREATE INDEX issues_org_page ON issues (org_id, (deleted_at IS NOT NULL), id);

-- +goose StatementBegin
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['project_type_configs','issue_aliases','issue_assignees','labels','issue_labels','issue_mutation_receipts'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I TO schoty_app
      USING (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)
      WITH CHECK (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;
-- +goose StatementEnd
GRANT SELECT, INSERT ON project_type_configs, issue_aliases, labels, issue_mutation_receipts TO schoty_app;
GRANT SELECT, INSERT, DELETE ON issue_assignees, issue_labels TO schoty_app;

-- +goose Down
DROP INDEX issues_org_page, issues_project_page;
DROP TABLE issue_mutation_receipts, issue_labels, labels, issue_assignees, issue_aliases;
ALTER TABLE issues DROP CONSTRAINT issue_date_order, DROP CONSTRAINT issue_number_positive,
  DROP COLUMN type_key, DROP COLUMN status, DROP COLUMN priority, DROP COLUMN description,
  DROP COLUMN start_date, DROP COLUMN due_date, DROP COLUMN creator_id;
DROP TRIGGER project_issue_types ON projects;
DROP FUNCTION seed_project_issue_types();
DROP TABLE project_type_configs, issue_types;

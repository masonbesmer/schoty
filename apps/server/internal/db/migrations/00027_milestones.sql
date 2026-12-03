-- +goose Up
-- Milestones and releases per project (V3-4, ADR 0042). An issue's milestone must belong
-- to the issue's project (composite foreign key).
CREATE TABLE milestones (
  org_id       uuid NOT NULL REFERENCES organizations (id),
  id           uuid NOT NULL DEFAULT uuidv7(),
  project_id   uuid NOT NULL,
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  description  text NOT NULL DEFAULT '' CHECK (length(description) <= 5000),
  start_date   date,
  target_date  date,
  state        text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'closed')),
  released_at  timestamptz,
  release_name text CHECK (length(release_name) BETWEEN 1 AND 100),
  created_by   uuid REFERENCES users (id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  version      bigint NOT NULL DEFAULT 1,
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, project_id, id),
  UNIQUE (org_id, project_id, name),
  CHECK (start_date IS NULL OR target_date IS NULL OR target_date >= start_date),
  CHECK (released_at IS NULL OR state = 'closed'),
  CHECK (release_name IS NULL OR released_at IS NOT NULL),
  FOREIGN KEY (org_id, project_id) REFERENCES projects (org_id, id)
);
ALTER TABLE milestones ENABLE ROW LEVEL SECURITY;
ALTER TABLE milestones FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON milestones TO schoty_app
  USING (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON milestones TO schoty_app;

ALTER TABLE issues ADD COLUMN milestone_id uuid;
ALTER TABLE issues ADD CONSTRAINT issues_milestone_fkey FOREIGN KEY (org_id, project_id, milestone_id)
  REFERENCES milestones (org_id, project_id, id);
CREATE INDEX issues_milestone ON issues (org_id, milestone_id) WHERE milestone_id IS NOT NULL;

-- +goose Down
DROP INDEX issues_milestone;
ALTER TABLE issues DROP CONSTRAINT issues_milestone_fkey;
ALTER TABLE issues DROP COLUMN milestone_id;
DROP TABLE milestones;

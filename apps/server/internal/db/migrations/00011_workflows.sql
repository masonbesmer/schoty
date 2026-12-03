-- +goose Up
CREATE TABLE workflows (
  org_id uuid NOT NULL REFERENCES organizations (id),
  id uuid NOT NULL DEFAULT uuidv7(),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  revision bigint NOT NULL DEFAULT 1,
  latest_version bigint NOT NULL DEFAULT 0,
  draft jsonb,
  PRIMARY KEY (org_id, id)
);
CREATE TABLE workflow_versions (
  org_id uuid NOT NULL,
  workflow_id uuid NOT NULL,
  version bigint NOT NULL CHECK (version > 0),
  definition jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object'),
  PRIMARY KEY (org_id, workflow_id, version),
  FOREIGN KEY (org_id, workflow_id) REFERENCES workflows (org_id, id)
);
CREATE TABLE workflow_mutation_receipts (
  org_id uuid NOT NULL,
  actor_id uuid NOT NULL REFERENCES users (id),
  operation text NOT NULL,
  request_key text NOT NULL,
  digest bytea NOT NULL CHECK (length(digest)=32),
  workflow_id uuid NOT NULL,
  revision bigint NOT NULL,
  PRIMARY KEY (org_id, actor_id, operation, request_key),
  FOREIGN KEY (org_id, workflow_id) REFERENCES workflows (org_id, id)
);

ALTER TABLE issues DROP CONSTRAINT issues_status_check,
  ADD CONSTRAINT issues_status_key CHECK (status ~ '^[a-z][a-z0-9-]{0,39}$');
ALTER TABLE project_type_configs ADD COLUMN workflow_id uuid, ADD COLUMN workflow_version bigint,
  ADD CONSTRAINT workflow_binding_version FOREIGN KEY (org_id, workflow_id, workflow_version)
    REFERENCES workflow_versions (org_id, workflow_id, version),
  ADD CHECK ((workflow_id IS NULL) = (workflow_version IS NULL));
CREATE INDEX project_types_workflow ON project_type_configs (org_id, workflow_id, project_id, type_key) WHERE workflow_id IS NOT NULL;

-- +goose StatementBegin
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['workflows','workflow_versions','workflow_mutation_receipts'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I TO schoty_app
      USING (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)
      WITH CHECK (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;
-- +goose StatementEnd
GRANT SELECT, INSERT, UPDATE ON workflows TO schoty_app;
GRANT SELECT, INSERT ON workflow_versions, workflow_mutation_receipts TO schoty_app;
GRANT UPDATE (workflow_id, workflow_version) ON project_type_configs TO schoty_app;

-- +goose Down
ALTER TABLE issues DROP CONSTRAINT issues_status_key,
  ADD CONSTRAINT issues_status_check CHECK (status = 'backlog');
DROP INDEX project_types_workflow;
ALTER TABLE project_type_configs DROP COLUMN workflow_id, DROP COLUMN workflow_version;
DROP TABLE workflow_mutation_receipts, workflow_versions, workflows;

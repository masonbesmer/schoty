-- +goose Up
-- V7-4 CSV import idempotency records (ADR 0058): a repeated import with the same
-- Idempotency-Key returns the first result. Only the file's SHA-256 and the created
-- issue ids and keys are kept, never the file's contents.
CREATE TABLE csv_imports (
  org_id uuid NOT NULL REFERENCES organizations (id),
  project_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES users (id),
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9._-]{1,128}$'),
  file_sha256 bytea NOT NULL CHECK (length(file_sha256) = 32),
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (org_id, user_id, request_key),
  FOREIGN KEY (org_id, project_id) REFERENCES projects (org_id, id) ON DELETE CASCADE
);
CREATE INDEX csv_imports_project ON csv_imports (org_id, project_id);
ALTER TABLE csv_imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE csv_imports FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON csv_imports TO schoty_app
  USING (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid);
GRANT SELECT, INSERT ON csv_imports TO schoty_app;

-- +goose Down
DROP TABLE csv_imports;

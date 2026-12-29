-- +goose Up
-- ADR 0211: how far a running CSV preview, CSV import or workspace import has come, so the person who started it sees a
-- determinate bar. The import itself stays one transaction; this row is written beside it, from a second connection, so it can
-- be read while that transaction runs. It holds counts only. A CSV row belongs to its workspace (tenant isolation as everywhere);
-- a workspace import has no workspace until it commits, so its row has none and only its user reads it. No foreign keys: the
-- import's transaction locks the user's and the workspace's rows, and a key check from the second connection would wait for it
-- while the import waits for the write. Rows are short-lived: those older than a day are removed when a new one starts, and a
-- purged workspace's go with it.
CREATE TABLE import_progress (
  user_id uuid NOT NULL,
  progress_key text NOT NULL CHECK (progress_key ~ '^[A-Za-z0-9._-]{1,128}$'),
  workspace_id uuid,
  kind text NOT NULL CHECK (kind IN ('csv_preview', 'csv_import', 'workspace_import')),
  phase text NOT NULL CHECK (phase IN ('reading', 'rows', 'files', 'finishing')),
  done integer NOT NULL DEFAULT 0 CHECK (done >= 0),
  total integer NOT NULL DEFAULT 0 CHECK (total >= 0 AND done <= total),
  state text NOT NULL DEFAULT 'running' CHECK (state IN ('running', 'succeeded', 'failed')),
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (user_id, progress_key),
  CHECK ((kind = 'workspace_import') = (workspace_id IS NULL))
);
CREATE INDEX import_progress_updated ON import_progress (updated_at);
ALTER TABLE import_progress ENABLE ROW LEVEL SECURITY;
ALTER TABLE import_progress FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON import_progress TO schoty_app
  USING (workspace_id IS NULL OR workspace_id = NULLIF(current_setting('schoty.workspace_id', true), '')::uuid)
  WITH CHECK (workspace_id IS NULL OR workspace_id = NULLIF(current_setting('schoty.workspace_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON import_progress TO schoty_app;

-- +goose Down
DROP TABLE import_progress;

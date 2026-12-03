-- +goose Up
-- Bulk edit receipts (V2-3, ADR 0036): a retried request returns the recorded per-issue
-- results instead of applying the changes again.
CREATE TABLE bulk_edit_receipts (
  org_id uuid NOT NULL REFERENCES organizations (id),
  actor_id uuid NOT NULL REFERENCES users (id),
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9._-]{1,128}$'),
  request_digest bytea NOT NULL CHECK (length(request_digest) = 32),
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (org_id, actor_id, request_key)
);
ALTER TABLE bulk_edit_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE bulk_edit_receipts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON bulk_edit_receipts TO schoty_app
  USING (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid);
GRANT SELECT, INSERT ON bulk_edit_receipts TO schoty_app;

-- +goose Down
DROP TABLE bulk_edit_receipts;

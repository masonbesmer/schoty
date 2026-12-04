-- +goose Up
-- V5-1 reschedule plans (ADR 0049): a preview stores the SHA-256 of its random token, the
-- caller, the requested dates and a digest of the planned changes and conflicts. Applying
-- recomputes the plan and compares digests; plans expire after 10 minutes.
CREATE TABLE reschedule_plans (
  org_id uuid NOT NULL REFERENCES organizations (id),
  token_hash bytea NOT NULL CHECK (length(token_hash) = 32),
  actor_id uuid NOT NULL REFERENCES users (id),
  issue_id uuid NOT NULL,
  start_date date,
  due_date date,
  plan_digest bytea NOT NULL CHECK (length(plan_digest) = 32),
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (org_id, token_hash),
  FOREIGN KEY (org_id, issue_id) REFERENCES issues (org_id, id)
);
CREATE INDEX reschedule_plans_expiry ON reschedule_plans (org_id, expires_at);
ALTER TABLE reschedule_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE reschedule_plans FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON reschedule_plans TO schoty_app
  USING (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid);
GRANT SELECT, INSERT, DELETE ON reschedule_plans TO schoty_app;

-- +goose Down
DROP TABLE reschedule_plans;

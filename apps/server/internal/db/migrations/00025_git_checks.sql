-- +goose Up
-- Individual CI checks per commit (V3-2, ADR 0040). A link's ci_status is computed from
-- these rows, so deliveries of single contexts in any order combine correctly.
CREATE TABLE git_checks (
  org_id        uuid NOT NULL,
  repository_id uuid NOT NULL,
  head_sha      text NOT NULL CHECK (head_sha ~ '^[0-9a-f]{40}$'),
  name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  status        text NOT NULL CHECK (status IN ('success', 'failure', 'pending')),
  url           text CHECK (url ~ '^https://' AND length(url) <= 2000),
  updated_at    timestamptz NOT NULL,
  PRIMARY KEY (org_id, repository_id, head_sha, name),
  FOREIGN KEY (org_id, repository_id) REFERENCES git_repositories (org_id, id) ON DELETE CASCADE
);
CREATE INDEX git_checks_age ON git_checks (org_id, updated_at);
ALTER TABLE git_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE git_checks FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON git_checks TO schoty_app
  USING (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON git_checks TO schoty_app;

-- +goose Down
DROP TABLE git_checks;

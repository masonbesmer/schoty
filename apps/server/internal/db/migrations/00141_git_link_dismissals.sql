-- +goose Up
-- QA A11-2: a link someone removed stays removed. Unlinking records the Git object here, and the
-- automatic issue-key match (webhook and poll) does not link it to that issue again. Linking it
-- explicitly removes the row. Gone with the issue or the repository; not exported (git links are
-- not imported either).
CREATE TABLE git_link_dismissals (
  workspace_id uuid NOT NULL,
  issue_id uuid NOT NULL,
  repository_id uuid NOT NULL,
  kind text NOT NULL,
  remote_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (workspace_id, issue_id, repository_id, kind, remote_id),
  FOREIGN KEY (workspace_id, issue_id) REFERENCES issues (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, repository_id) REFERENCES git_repositories (workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX git_link_dismissals_repository ON git_link_dismissals (workspace_id, repository_id);
ALTER TABLE git_link_dismissals ENABLE ROW LEVEL SECURITY;
ALTER TABLE git_link_dismissals FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON git_link_dismissals TO schoty_app
  USING (workspace_id = NULLIF(current_setting('schoty.workspace_id', true), '')::uuid)
  WITH CHECK (workspace_id = NULLIF(current_setting('schoty.workspace_id', true), '')::uuid);
GRANT SELECT, INSERT, DELETE ON git_link_dismissals TO schoty_app;

-- +goose Down
DROP TABLE git_link_dismissals;

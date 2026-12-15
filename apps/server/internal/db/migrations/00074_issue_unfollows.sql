-- +goose Up
-- ADR 0105 (amends ADR 0056): a creator who does not follow an issue (QA A17-10). A CSV import can leave the importer
-- out of the issues it creates; a row here keeps the issue's creator from hearing of its comments, status changes and
-- approvals as its creator. Assignments, mentions and explicit watching still reach them. Personal notification state
-- like issue_watchers: it belongs to the membership (leaving the workspace deletes it) and is not exported.
CREATE TABLE issue_unfollows (
  workspace_id uuid NOT NULL,
  issue_id uuid NOT NULL,
  user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (workspace_id, issue_id, user_id),
  FOREIGN KEY (workspace_id, issue_id) REFERENCES issues (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, user_id) REFERENCES workspace_memberships (workspace_id, user_id) ON DELETE CASCADE
);
-- Membership cascades look rows up by user.
CREATE INDEX issue_unfollows_user ON issue_unfollows (workspace_id, user_id);
ALTER TABLE issue_unfollows ENABLE ROW LEVEL SECURITY;
ALTER TABLE issue_unfollows FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON issue_unfollows TO schoty_app
  USING (workspace_id = NULLIF(current_setting('schoty.workspace_id', true), '')::uuid)
  WITH CHECK (workspace_id = NULLIF(current_setting('schoty.workspace_id', true), '')::uuid);
GRANT SELECT, INSERT, DELETE ON issue_unfollows TO schoty_app;

-- +goose Down
DROP TABLE issue_unfollows;

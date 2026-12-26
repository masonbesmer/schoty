-- +goose Up
-- ADR 0204: who gets a project's new issues when nobody is chosen. A member of the workspace; when the membership ends, the
-- project has no default again. Whether the person can still be assigned is checked when an issue is made.
ALTER TABLE projects
  ADD COLUMN default_assignee_id uuid,
  ADD CONSTRAINT projects_default_assignee_fkey FOREIGN KEY (workspace_id, default_assignee_id)
    REFERENCES workspace_memberships (workspace_id, user_id) ON DELETE SET NULL (default_assignee_id);
CREATE INDEX projects_default_assignee ON projects (workspace_id, default_assignee_id) WHERE default_assignee_id IS NOT NULL;

-- +goose Down
ALTER TABLE projects DROP COLUMN default_assignee_id;

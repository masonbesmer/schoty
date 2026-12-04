-- +goose Up
-- V7-1 approval-driven workflow conditions (ADR 0055). An approval belongs to an issue's
-- current status: every status or project change deletes the issue's approvals in the
-- changing transaction (trigger below), whatever path changed it. Leaving the organization removes
-- a person's approvals.
CREATE TABLE issue_approvals (
  org_id uuid NOT NULL,
  issue_id uuid NOT NULL,
  user_id uuid NOT NULL,
  approved_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (org_id, issue_id, user_id),
  FOREIGN KEY (org_id, issue_id) REFERENCES issues (org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, user_id) REFERENCES org_memberships (org_id, user_id) ON DELETE CASCADE
);
ALTER TABLE issue_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE issue_approvals FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON issue_approvals TO schoty_app
  USING (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid);
GRANT SELECT, INSERT, DELETE ON issue_approvals TO schoty_app;

-- The reset runs as the table owner without row-level security, keyed on the changed
-- issue, so no transaction setting can filter it. A move to another project resets
-- too: the same status id belongs to the other project's workflow.
-- +goose StatementBegin
CREATE FUNCTION reset_issue_approvals() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
BEGIN
  DELETE FROM issue_approvals WHERE org_id = NEW.org_id AND issue_id = NEW.id;
  RETURN NULL;
END;
$$;
-- +goose StatementEnd
CREATE TRIGGER issue_approvals_reset AFTER UPDATE OF status, project_id ON issues
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status OR OLD.project_id IS DISTINCT FROM NEW.project_id)
  EXECUTE FUNCTION reset_issue_approvals();

ALTER TABLE notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check CHECK (kind IN ('assigned', 'mentioned', 'commented', 'status_changed', 'automation', 'agent', 'approval', 'approved'));
ALTER TABLE notification_preferences DROP CONSTRAINT notification_preferences_kind_check;
ALTER TABLE notification_preferences ADD CONSTRAINT notification_preferences_kind_check CHECK (kind IN ('assigned', 'mentioned', 'commented', 'status_changed', 'automation', 'agent', 'approval', 'approved'));

-- +goose Down
DELETE FROM notifications WHERE kind = 'approved';
DELETE FROM notification_preferences WHERE kind = 'approved';
ALTER TABLE notification_preferences DROP CONSTRAINT notification_preferences_kind_check;
ALTER TABLE notification_preferences ADD CONSTRAINT notification_preferences_kind_check CHECK (kind IN ('assigned', 'mentioned', 'commented', 'status_changed', 'automation', 'agent', 'approval'));
ALTER TABLE notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check CHECK (kind IN ('assigned', 'mentioned', 'commented', 'status_changed', 'automation', 'agent', 'approval'));
DROP TRIGGER issue_approvals_reset ON issues;
DROP FUNCTION reset_issue_approvals();
DROP TABLE issue_approvals;

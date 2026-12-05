-- +goose Up
-- V7-2 notification rules and issue watching (ADR 0056). Both belong to a member: leaving
-- the organization deletes them (cascade from org_memberships). Delivery rechecks read access,
-- so a rule or watch on something the person can no longer read produces nothing.
CREATE TABLE notification_rules (
  org_id uuid NOT NULL,
  user_id uuid NOT NULL,
  project_id uuid NOT NULL,
  level text NOT NULL CHECK (level IN ('participating', 'all', 'mute')),
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (org_id, user_id, project_id),
  FOREIGN KEY (org_id, project_id) REFERENCES projects (org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, user_id) REFERENCES org_memberships (org_id, user_id) ON DELETE CASCADE
);
CREATE INDEX notification_rules_project ON notification_rules (org_id, project_id);

CREATE TABLE issue_watchers (
  org_id uuid NOT NULL,
  issue_id uuid NOT NULL,
  user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (org_id, issue_id, user_id),
  FOREIGN KEY (org_id, issue_id) REFERENCES issues (org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, user_id) REFERENCES org_memberships (org_id, user_id) ON DELETE CASCADE
);
-- Membership cascades look rows up by user.
CREATE INDEX issue_watchers_user ON issue_watchers (org_id, user_id);
CREATE INDEX issue_approvals_user ON issue_approvals (org_id, user_id);

-- +goose StatementBegin
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['notification_rules','issue_watchers'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I TO schoty_app
      USING (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)
      WITH CHECK (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;
-- +goose StatementEnd
GRANT SELECT, INSERT, UPDATE, DELETE ON notification_rules TO schoty_app;
GRANT SELECT, INSERT, DELETE ON issue_watchers TO schoty_app;

ALTER TABLE notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check CHECK (kind IN ('assigned', 'mentioned', 'commented', 'status_changed', 'automation', 'agent', 'approval', 'approved', 'created'));
ALTER TABLE notification_preferences DROP CONSTRAINT notification_preferences_kind_check;
ALTER TABLE notification_preferences ADD CONSTRAINT notification_preferences_kind_check CHECK (kind IN ('assigned', 'mentioned', 'commented', 'status_changed', 'automation', 'agent', 'approval', 'approved', 'created'));

-- +goose Down
DELETE FROM notifications WHERE kind = 'created';
DELETE FROM notification_preferences WHERE kind = 'created';
ALTER TABLE notification_preferences DROP CONSTRAINT notification_preferences_kind_check;
ALTER TABLE notification_preferences ADD CONSTRAINT notification_preferences_kind_check CHECK (kind IN ('assigned', 'mentioned', 'commented', 'status_changed', 'automation', 'agent', 'approval', 'approved'));
ALTER TABLE notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check CHECK (kind IN ('assigned', 'mentioned', 'commented', 'status_changed', 'automation', 'agent', 'approval', 'approved'));
DROP INDEX issue_approvals_user;
DROP TABLE issue_watchers, notification_rules;

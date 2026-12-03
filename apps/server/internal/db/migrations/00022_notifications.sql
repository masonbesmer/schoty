-- +goose Up
-- In-app and email notifications (V2-4/V2-5, ADR 0037). Rows are written in the same
-- transaction as their cause; reading rechecks that the recipient can still see the issue.
CREATE TABLE notifications (
  org_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT uuidv7(),
  recipient_id uuid NOT NULL REFERENCES users (id),
  kind text NOT NULL CHECK (kind IN ('assigned', 'mentioned', 'commented', 'status_changed')),
  issue_id uuid NOT NULL,
  comment_id uuid,
  actor_id uuid NOT NULL REFERENCES users (id),
  cause text NOT NULL CHECK (length(cause) <= 200),
  in_app boolean NOT NULL,
  email_state text NOT NULL DEFAULT 'none' CHECK (email_state IN ('none', 'pending', 'sent', 'dropped')),
  email_attempts smallint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  read_at timestamptz,
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, recipient_id, kind, cause),
  FOREIGN KEY (org_id, issue_id) REFERENCES issues (org_id, id),
  FOREIGN KEY (org_id, issue_id, comment_id) REFERENCES issue_comments (org_id, issue_id, id),
  CHECK (recipient_id <> actor_id)
);
CREATE INDEX notifications_inbox ON notifications (org_id, recipient_id, id DESC) WHERE in_app;
CREATE INDEX notifications_unread ON notifications (org_id, recipient_id) WHERE in_app AND read_at IS NULL;

CREATE TABLE notification_preferences (
  org_id uuid NOT NULL REFERENCES organizations (id),
  user_id uuid NOT NULL REFERENCES users (id),
  kind text NOT NULL CHECK (kind IN ('assigned', 'mentioned', 'commented', 'status_changed')),
  in_app boolean NOT NULL,
  email boolean NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (org_id, user_id, kind)
);

-- +goose StatementBegin
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['notifications','notification_preferences'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I TO schoty_app
      USING (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)
      WITH CHECK (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;
-- +goose StatementEnd
GRANT SELECT, INSERT, UPDATE ON notifications TO schoty_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON notification_preferences TO schoty_app;

-- The mailer finds pending email across organizations, then works inside each
-- organization's scope. Only identifiers leave this function.
-- +goose StatementBegin
CREATE FUNCTION pending_notification_emails(max_rows integer) RETURNS TABLE (org_id uuid, id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
  SELECT n.org_id, n.id FROM notifications n WHERE n.email_state = 'pending' ORDER BY n.id LIMIT max_rows
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION pending_notification_emails(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pending_notification_emails(integer) TO schoty_app;
CREATE INDEX notifications_email_pending ON notifications (id) WHERE email_state = 'pending';

-- +goose Down
DROP FUNCTION pending_notification_emails(integer);
DROP TABLE notification_preferences, notifications;

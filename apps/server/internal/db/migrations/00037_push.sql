-- +goose Up
-- V5-3 direct APNs push and agent run Live Activities (ADR 0051).
-- A device token belongs to one user on the instance (re-registration moves it) and to the
-- session that registered it; revoking that session or disabling the account removes it.
CREATE TABLE push_devices (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  token text NOT NULL UNIQUE CHECK (token ~ '^[0-9a-f]+$' AND length(token) <= 200),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  session_id uuid NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  environment text NOT NULL CHECK (environment IN ('sandbox', 'production')),
  topic text NOT NULL CHECK (topic ~ '^[A-Za-z0-9][A-Za-z0-9.-]*$' AND length(topic) <= 155),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX push_devices_user ON push_devices (user_id);
CREATE INDEX push_devices_session ON push_devices (session_id);
GRANT SELECT, INSERT, UPDATE, DELETE ON push_devices TO schoty_app;

-- ActivityKit push tokens for one run's Live Activity, held by a person who can read it.
CREATE TABLE agent_run_live_activities (
  org_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT uuidv7(),
  run_id uuid NOT NULL,
  token text NOT NULL CHECK (token ~ '^[0-9a-f]+$' AND length(token) <= 200),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  session_id uuid NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  environment text NOT NULL CHECK (environment IN ('sandbox', 'production')),
  topic text NOT NULL CHECK (topic ~ '^[A-Za-z0-9][A-Za-z0-9.-]*$' AND length(topic) <= 155),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, token),
  FOREIGN KEY (org_id, run_id) REFERENCES agent_runs (org_id, id) ON DELETE CASCADE
);
CREATE INDEX agent_run_live_activities_run ON agent_run_live_activities (org_id, run_id);
CREATE INDEX agent_run_live_activities_session ON agent_run_live_activities (session_id);
ALTER TABLE agent_run_live_activities ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_run_live_activities FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON agent_run_live_activities TO schoty_app
  USING (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON agent_run_live_activities TO schoty_app;

-- Per-kind push channel; NULL means the kind's default.
ALTER TABLE notification_preferences ADD COLUMN push boolean;

-- Session revocation (logout, revoke, refresh reuse, password reset) and account disable
-- remove the tokens, whichever path made the change.
-- +goose StatementBegin
CREATE FUNCTION remove_push_tokens() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
BEGIN
  IF TG_TABLE_NAME = 'sessions' THEN
    DELETE FROM push_devices WHERE session_id = NEW.id;
    DELETE FROM agent_run_live_activities WHERE session_id = NEW.id;
  ELSE
    DELETE FROM push_devices WHERE user_id = NEW.id;
    DELETE FROM agent_run_live_activities WHERE user_id = NEW.id;
  END IF;
  RETURN NULL;
END;
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION remove_push_tokens() FROM PUBLIC;
CREATE TRIGGER session_revoked_push AFTER UPDATE OF revoked_at ON sessions
  FOR EACH ROW WHEN (OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL) EXECUTE FUNCTION remove_push_tokens();
CREATE TRIGGER user_disabled_push AFTER UPDATE OF status ON users
  FOR EACH ROW WHEN (NEW.status <> 'active') EXECUTE FUNCTION remove_push_tokens();

-- +goose Down
DROP TRIGGER user_disabled_push ON users;
DROP TRIGGER session_revoked_push ON sessions;
DROP FUNCTION remove_push_tokens();
ALTER TABLE notification_preferences DROP COLUMN push;
DROP TABLE agent_run_live_activities, push_devices;

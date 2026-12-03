-- +goose Up
-- Durable automation (V3-5, ADR 0043): rules with immutable published versions, runs
-- unique per rule and trigger, and steps that commit with their effects.
CREATE TABLE automation_rules (
  org_id            uuid NOT NULL REFERENCES organizations (id),
  id                uuid NOT NULL DEFAULT uuidv7(),
  project_id        uuid NOT NULL,
  name              text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  draft             jsonb NOT NULL,
  published_version integer CHECK (published_version > 0),
  trigger_type      text,             -- of the published version
  enabled           boolean NOT NULL DEFAULT false,
  disabled_reason   text CHECK (disabled_reason IN ('manual', 'owner_lost_access', 'invalid')),
  owner_id          uuid REFERENCES users (id),
  next_run_at       timestamptz,      -- schedule triggers
  last_scheduled_at timestamptz,
  webhook_secret    bytea,
  skipped_runs      bigint NOT NULL DEFAULT 0,
  last_skip_reason  text CHECK (last_skip_reason IN ('rate_limited', 'depth_limit')),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  version           bigint NOT NULL DEFAULT 1,
  PRIMARY KEY (org_id, id),
  CHECK (NOT enabled OR (published_version IS NOT NULL AND owner_id IS NOT NULL)),
  FOREIGN KEY (org_id, project_id) REFERENCES projects (org_id, id)
);
CREATE INDEX automation_rules_trigger ON automation_rules (org_id, project_id, trigger_type) WHERE enabled;
CREATE INDEX automation_rules_due ON automation_rules (next_run_at) WHERE enabled AND next_run_at IS NOT NULL;

CREATE TABLE automation_rule_versions (
  org_id       uuid NOT NULL,
  rule_id      uuid NOT NULL,
  number       integer NOT NULL CHECK (number > 0),
  definition   jsonb NOT NULL,
  published_by uuid NOT NULL REFERENCES users (id),
  published_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, rule_id, number),
  FOREIGN KEY (org_id, rule_id) REFERENCES automation_rules (org_id, id) ON DELETE CASCADE
);

CREATE TABLE automation_runs (
  org_id         uuid NOT NULL,
  id             uuid NOT NULL DEFAULT uuidv7(),
  rule_id        uuid NOT NULL,
  rule_version   integer NOT NULL,
  trigger_key    text NOT NULL CHECK (length(trigger_key) BETWEEN 1 AND 200),
  trigger_type   text NOT NULL,
  issue_id       uuid,
  status         text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'waiting', 'succeeded', 'failed', 'canceled')),
  depth          integer NOT NULL DEFAULT 0 CHECK (depth BETWEEN 0 AND 8),
  causation_run  uuid,
  error          text CHECK (length(error) <= 500),
  created_at     timestamptz NOT NULL DEFAULT now(),
  finished_at    timestamptz,
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, rule_id, trigger_key),
  FOREIGN KEY (org_id, rule_id, rule_version) REFERENCES automation_rule_versions (org_id, rule_id, number) ON DELETE CASCADE,
  FOREIGN KEY (org_id, issue_id) REFERENCES issues (org_id, id)
);
CREATE INDEX automation_runs_rule ON automation_runs (org_id, rule_id, id DESC);
CREATE INDEX automation_runs_recent ON automation_runs (org_id, created_at);

CREATE TABLE automation_steps (
  org_id       uuid NOT NULL,
  run_id       uuid NOT NULL,
  node_id      text NOT NULL,
  status       text NOT NULL CHECK (status IN ('succeeded', 'failed', 'waiting')),
  outcome      text CHECK (outcome IN ('true', 'false', 'done')),
  attempts     integer NOT NULL DEFAULT 1,
  error        text CHECK (length(error) <= 500),
  scheduled_at timestamptz,
  finished_at  timestamptz,
  PRIMARY KEY (org_id, run_id, node_id),
  FOREIGN KEY (org_id, run_id) REFERENCES automation_runs (org_id, id) ON DELETE CASCADE
);

-- Inbound webhook deliveries are deduplicated by the run's trigger key.

-- +goose StatementBegin
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['automation_rules','automation_rule_versions','automation_runs','automation_steps'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I TO schoty_app
      USING (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)
      WITH CHECK (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;
-- +goose StatementEnd
GRANT SELECT, INSERT, UPDATE, DELETE ON automation_rules, automation_rule_versions, automation_runs, automation_steps TO schoty_app;

-- The scheduler finds due rules across organizations; only identifiers leave this function.
-- +goose StatementBegin
CREATE FUNCTION due_automation_rules(at timestamptz, max_rows integer) RETURNS TABLE (org_id uuid, id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
  SELECT r.org_id, r.id FROM automation_rules r
  WHERE r.enabled AND r.next_run_at <= at ORDER BY r.next_run_at LIMIT max_rows
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION due_automation_rules(timestamptz, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION due_automation_rules(timestamptz, integer) TO schoty_app;

ALTER TABLE notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check CHECK (kind IN ('assigned', 'mentioned', 'commented', 'status_changed', 'automation'));
ALTER TABLE notifications ADD COLUMN message text CHECK (length(message) <= 500);
ALTER TABLE notification_preferences DROP CONSTRAINT notification_preferences_kind_check;
ALTER TABLE notification_preferences ADD CONSTRAINT notification_preferences_kind_check CHECK (kind IN ('assigned', 'mentioned', 'commented', 'status_changed', 'automation'));

-- +goose Down
DELETE FROM notifications WHERE kind = 'automation';
DELETE FROM notification_preferences WHERE kind = 'automation';
ALTER TABLE notification_preferences DROP CONSTRAINT notification_preferences_kind_check;
ALTER TABLE notification_preferences ADD CONSTRAINT notification_preferences_kind_check CHECK (kind IN ('assigned', 'mentioned', 'commented', 'status_changed'));
ALTER TABLE notifications DROP COLUMN message;
ALTER TABLE notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check CHECK (kind IN ('assigned', 'mentioned', 'commented', 'status_changed'));
DROP FUNCTION due_automation_rules(timestamptz, integer);
DROP TABLE automation_steps, automation_runs, automation_rule_versions, automation_rules;

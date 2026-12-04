-- +goose Up
-- Agent profiles, pipelines, runs and approvals (V4-3, ADR 0046). The platform stores
-- desired state, leases runs to external agents, and records their progress, usage and
-- approvals; it never executes agents. Published pipeline versions, run events and
-- approval payloads are immutable: the application role has no UPDATE on them.
CREATE TABLE agent_profiles (
  org_id              uuid NOT NULL REFERENCES organizations (id),
  id                  uuid NOT NULL DEFAULT uuidv7(),
  service_identity_id uuid NOT NULL,
  display_name        text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 100),
  avatar_color        text NOT NULL CHECK (avatar_color ~ '^#[0-9a-f]{6}$'),
  capabilities        text[] NOT NULL DEFAULT '{}' CHECK (cardinality(capabilities) <= 20),
  harness             text NOT NULL DEFAULT '' CHECK (length(harness) <= 100),
  repository_ids      uuid[] NOT NULL DEFAULT '{}' CHECK (cardinality(repository_ids) <= 50),
  concurrency         integer NOT NULL DEFAULT 1 CHECK (concurrency BETWEEN 1 AND 10),
  start_approval      boolean NOT NULL DEFAULT true,
  enabled             boolean NOT NULL DEFAULT true,
  created_by          uuid NOT NULL REFERENCES users (id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  version             bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, service_identity_id),
  FOREIGN KEY (org_id, service_identity_id) REFERENCES service_identities (org_id, user_id)
);

CREATE TABLE pipelines (
  org_id            uuid NOT NULL REFERENCES organizations (id),
  id                uuid NOT NULL DEFAULT uuidv7(),
  project_id        uuid NOT NULL,
  name              text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  draft             jsonb NOT NULL,
  published_version integer CHECK (published_version > 0),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  version           bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, project_id) REFERENCES projects (org_id, id)
);
CREATE INDEX pipelines_project ON pipelines (org_id, project_id);

CREATE TABLE pipeline_versions (
  org_id       uuid NOT NULL,
  pipeline_id  uuid NOT NULL,
  number       integer NOT NULL CHECK (number > 0),
  definition   jsonb NOT NULL,
  published_by uuid NOT NULL REFERENCES users (id),
  published_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, pipeline_id, number),
  FOREIGN KEY (org_id, pipeline_id) REFERENCES pipelines (org_id, id)
);

CREATE TABLE agent_runs (
  org_id              uuid NOT NULL REFERENCES organizations (id),
  id                  uuid NOT NULL DEFAULT uuidv7(),
  project_id          uuid NOT NULL,
  issue_id            uuid NOT NULL,
  profile_id          uuid NOT NULL,
  agent_user_id       uuid NOT NULL REFERENCES users (id),  -- the profile's service identity when queued
  pipeline_id         uuid NOT NULL,
  pipeline_version    integer NOT NULL,
  definition          jsonb NOT NULL,                       -- snapshot of the published version
  requested_by        uuid NOT NULL REFERENCES users (id),
  automation_run_id   uuid,
  state               text NOT NULL CHECK (state IN ('queued', 'ready', 'leased', 'running', 'waiting_approval', 'cancel_requested',
                        'succeeded', 'failed', 'canceled', 'unknown')),
  fence               bigint NOT NULL DEFAULT 0 CHECK (fence >= 0),
  lease_hash          bytea CHECK (length(lease_hash) = 32),
  lease_expires_at    timestamptz,
  claimed_at          timestamptz,
  heartbeat_at        timestamptz,
  last_seq            bigint NOT NULL DEFAULT 0 CHECK (last_seq >= 0),
  reservation_id      uuid,
  currency            text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  estimate_minor      bigint NOT NULL DEFAULT 0 CHECK (estimate_minor >= 0),
  estimate_tokens     bigint NOT NULL DEFAULT 0 CHECK (estimate_tokens >= 0),
  budget_breached     boolean NOT NULL DEFAULT false,
  outputs             jsonb,
  error               text CHECK (length(error) <= 2000),
  pull_request_url    text CHECK (pull_request_url ~ '^https://' AND length(pull_request_url) <= 2000),
  pull_request_number integer CHECK (pull_request_number > 0),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  finished_at         timestamptz,
  version             bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, issue_id) REFERENCES issues (org_id, id),
  FOREIGN KEY (org_id, project_id) REFERENCES projects (org_id, id),
  FOREIGN KEY (org_id, profile_id) REFERENCES agent_profiles (org_id, id),
  FOREIGN KEY (org_id, pipeline_id, pipeline_version) REFERENCES pipeline_versions (org_id, pipeline_id, number),
  CHECK ((state IN ('leased', 'running', 'waiting_approval', 'cancel_requested')) <= (lease_hash IS NOT NULL AND lease_expires_at IS NOT NULL))
);
CREATE INDEX agent_runs_list ON agent_runs (org_id, id DESC);
CREATE INDEX agent_runs_issue ON agent_runs (org_id, issue_id, id DESC);
CREATE INDEX agent_runs_profile_state ON agent_runs (org_id, profile_id, state);
CREATE INDEX agent_runs_lease ON agent_runs (lease_expires_at) WHERE state IN ('leased', 'running', 'waiting_approval', 'cancel_requested');

CREATE TABLE agent_run_stages (
  org_id      uuid NOT NULL,
  run_id      uuid NOT NULL,
  stage_id    text NOT NULL,
  position    integer NOT NULL,
  state       text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'running', 'succeeded', 'failed')),
  attempts    integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  started_at  timestamptz,
  finished_at timestamptz,
  PRIMARY KEY (org_id, run_id, stage_id),
  FOREIGN KEY (org_id, run_id) REFERENCES agent_runs (org_id, id)
);

-- Events are append-only; seq is exactly the previous one plus one (agent_runs.last_seq).
CREATE TABLE agent_run_events (
  org_id       uuid NOT NULL,
  run_id       uuid NOT NULL,
  seq          bigint NOT NULL CHECK (seq > 0),
  fence        bigint NOT NULL,
  stage_id     text,
  stage_state  text CHECK (stage_state IN ('running', 'succeeded', 'failed')),
  message      text NOT NULL DEFAULT '' CHECK (length(message) <= 2000),  -- redacted
  artifacts    jsonb NOT NULL DEFAULT '[]',
  pull_request jsonb,
  payload_hash bytea NOT NULL CHECK (length(payload_hash) = 32),       -- of the request as sent, for replays
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, run_id, seq),
  FOREIGN KEY (org_id, run_id) REFERENCES agent_runs (org_id, id)
);

CREATE TABLE agent_run_usage (
  org_id         uuid NOT NULL,
  run_id         uuid NOT NULL,
  usage_id       text NOT NULL CHECK (length(usage_id) BETWEEN 1 AND 200),
  reservation_id uuid NOT NULL,
  input_tokens   bigint NOT NULL CHECK (input_tokens >= 0),
  output_tokens  bigint NOT NULL CHECK (output_tokens >= 0),
  cost_minor     bigint CHECK (cost_minor >= 0),  -- null: unknown, never zero
  currency       text CHECK (currency ~ '^[A-Z]{3}$'),
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, run_id, usage_id),
  FOREIGN KEY (org_id, run_id) REFERENCES agent_runs (org_id, id)
);
CREATE INDEX agent_run_usage_reservation ON agent_run_usage (org_id, reservation_id);

CREATE TABLE agent_approvals (
  org_id       uuid NOT NULL,
  id           uuid NOT NULL DEFAULT uuidv7(),
  run_id       uuid NOT NULL,
  project_id   uuid NOT NULL,
  stage_id     text,
  kind         text NOT NULL CHECK (kind IN ('start', 'stage', 'merge', 'custom')),
  summary      text NOT NULL CHECK (length(summary) BETWEEN 1 AND 1000),
  payload      jsonb NOT NULL DEFAULT '{}',
  payload_hash bytea NOT NULL CHECK (length(payload_hash) = 32),
  requested_by uuid NOT NULL REFERENCES users (id),
  state        text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'approved', 'rejected', 'expired', 'canceled')),
  expires_at   timestamptz NOT NULL,
  decided_by   uuid REFERENCES users (id),
  decided_at   timestamptz,
  comment      text CHECK (length(comment) <= 1000),
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, run_id) REFERENCES agent_runs (org_id, id),
  CHECK ((kind = 'stage') = (stage_id IS NOT NULL))
);
CREATE INDEX agent_approvals_run ON agent_approvals (org_id, run_id);
CREATE INDEX agent_approvals_pending ON agent_approvals (org_id, project_id) WHERE state = 'pending';
CREATE INDEX agent_approvals_expiry ON agent_approvals (expires_at) WHERE state = 'pending';
CREATE UNIQUE INDEX agent_approvals_one_pending ON agent_approvals (org_id, run_id) WHERE state = 'pending';

-- +goose StatementBegin
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['agent_profiles','pipelines','pipeline_versions','agent_runs','agent_run_stages','agent_run_events','agent_run_usage','agent_approvals'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I TO schoty_app
      USING (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)
      WITH CHECK (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;
-- +goose StatementEnd
GRANT SELECT, INSERT, UPDATE, DELETE ON agent_profiles TO schoty_app;
GRANT SELECT, INSERT, UPDATE ON pipelines, agent_runs, agent_run_stages TO schoty_app;
GRANT SELECT, INSERT ON pipeline_versions, agent_run_events, agent_run_usage TO schoty_app;
GRANT SELECT, INSERT ON agent_approvals TO schoty_app;
GRANT UPDATE (state, decided_by, decided_at, comment) ON agent_approvals TO schoty_app;

-- The lease reaper and approval expiry find due rows across organizations, then work
-- inside each organization's scope. Only identifiers leave these functions.
-- +goose StatementBegin
CREATE FUNCTION expired_agent_leases(max_rows integer) RETURNS TABLE (org_id uuid, id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
  SELECT r.org_id, r.id FROM agent_runs r
  WHERE r.state IN ('leased', 'running', 'waiting_approval', 'cancel_requested') AND r.lease_expires_at < now()
  ORDER BY r.lease_expires_at LIMIT max_rows
$$;
CREATE FUNCTION expired_agent_approvals(max_rows integer) RETURNS TABLE (org_id uuid, id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
  SELECT a.org_id, a.id FROM agent_approvals a WHERE a.state = 'pending' AND a.expires_at < now()
  ORDER BY a.expires_at LIMIT max_rows
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION expired_agent_leases(integer), expired_agent_approvals(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION expired_agent_leases(integer), expired_agent_approvals(integer) TO schoty_app;

ALTER TABLE notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check CHECK (kind IN ('assigned', 'mentioned', 'commented', 'status_changed', 'automation', 'agent', 'approval'));
ALTER TABLE notification_preferences DROP CONSTRAINT notification_preferences_kind_check;
ALTER TABLE notification_preferences ADD CONSTRAINT notification_preferences_kind_check CHECK (kind IN ('assigned', 'mentioned', 'commented', 'status_changed', 'automation', 'agent', 'approval'));

-- +goose Down
DELETE FROM notifications WHERE kind IN ('agent', 'approval');
DELETE FROM notification_preferences WHERE kind IN ('agent', 'approval');
ALTER TABLE notification_preferences DROP CONSTRAINT notification_preferences_kind_check;
ALTER TABLE notification_preferences ADD CONSTRAINT notification_preferences_kind_check CHECK (kind IN ('assigned', 'mentioned', 'commented', 'status_changed', 'automation'));
ALTER TABLE notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check CHECK (kind IN ('assigned', 'mentioned', 'commented', 'status_changed', 'automation'));
DROP FUNCTION expired_agent_approvals(integer), expired_agent_leases(integer);
DROP TABLE agent_approvals, agent_run_usage, agent_run_events, agent_run_stages, agent_runs, pipeline_versions, pipelines, agent_profiles;

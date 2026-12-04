-- +goose Up
-- Model providers, budgets and AI assist (V4-2, ADR 0045). Provider API keys are sealed
-- with the instance master key. Budgets cap spend per organization, project, user or
-- agent; every model call reserves an estimate against all applicable budgets first.
-- Unknown cost is stored as null, never as zero.
CREATE TABLE model_providers (
  org_id             uuid NOT NULL REFERENCES organizations (id),
  id                 uuid NOT NULL DEFAULT uuidv7(),
  name               text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  kind               text NOT NULL CHECK (kind IN ('openai', 'anthropic', 'gemini', 'ollama', 'openai_compatible')),
  base_url           text NOT NULL CHECK (length(base_url) BETWEEN 1 AND 2000),
  api_key            bytea,
  model              text NOT NULL CHECK (length(model) BETWEEN 1 AND 200),
  input_price_minor  bigint NOT NULL CHECK (input_price_minor BETWEEN 0 AND 1000000000),  -- per million tokens
  output_price_minor bigint NOT NULL CHECK (output_price_minor BETWEEN 0 AND 1000000000),
  currency           text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  price_version      text NOT NULL DEFAULT '' CHECK (length(price_version) <= 100),
  allowed_fields     text[] NOT NULL DEFAULT '{}' CHECK (allowed_fields <@ ARRAY['title', 'description', 'labels', 'status', 'comments']),
  enabled            boolean NOT NULL DEFAULT true,
  created_by         uuid NOT NULL REFERENCES users (id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  version            bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, name),
  CHECK (api_key IS NOT NULL OR kind IN ('ollama', 'openai_compatible'))
);

CREATE TABLE ai_budgets (
  org_id       uuid NOT NULL REFERENCES organizations (id),
  id           uuid NOT NULL DEFAULT uuidv7(),
  scope        text NOT NULL CHECK (scope IN ('org', 'project', 'user', 'agent')),
  scope_id     uuid,  -- project id, user id, or service identity (user) id; null for org
  period       text NOT NULL CHECK (period IN ('monthly', 'total')),
  limit_minor  bigint CHECK (limit_minor >= 0),
  limit_tokens bigint CHECK (limit_tokens >= 0),
  currency     text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  created_by   uuid NOT NULL REFERENCES users (id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  version      bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  PRIMARY KEY (org_id, id),
  UNIQUE NULLS NOT DISTINCT (org_id, scope, scope_id, period),
  CHECK (limit_minor IS NOT NULL OR limit_tokens IS NOT NULL),
  CHECK ((scope = 'org') = (scope_id IS NULL))
);

-- The reservation ledger. Spend of a budget = settled actual (its estimate when the
-- actual is unknown) + open reservations' estimates, within the period.
CREATE TABLE ai_reservations (
  org_id          uuid NOT NULL REFERENCES organizations (id),
  id              uuid NOT NULL DEFAULT uuidv7(),
  subject_kind    text NOT NULL CHECK (subject_kind IN ('model_invocation', 'agent_run')),
  subject_id      uuid NOT NULL,
  project_id      uuid,
  user_id         uuid,
  agent_id        uuid,
  currency        text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  estimate_minor  bigint NOT NULL CHECK (estimate_minor >= 0),
  estimate_tokens bigint NOT NULL CHECK (estimate_tokens >= 0),
  actual_minor    bigint CHECK (actual_minor >= 0),
  actual_tokens   bigint CHECK (actual_tokens >= 0),
  status          text NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved', 'settled', 'released')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  settled_at      timestamptz,
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, subject_kind, subject_id),
  CHECK ((status = 'reserved') = (settled_at IS NULL))
);
CREATE INDEX ai_reservations_period ON ai_reservations (org_id, created_at);

CREATE TABLE model_invocations (
  org_id        uuid NOT NULL REFERENCES organizations (id),
  id            uuid NOT NULL,  -- the reservation's subject id
  provider_id   uuid,
  user_id       uuid NOT NULL REFERENCES users (id),
  issue_id      uuid NOT NULL,
  purpose       text NOT NULL CHECK (purpose IN ('summary', 'subtasks')),
  input_tokens  bigint CHECK (input_tokens >= 0),   -- null: the provider did not report usage
  output_tokens bigint CHECK (output_tokens >= 0),
  cost_minor    bigint CHECK (cost_minor >= 0),     -- null: unknown
  currency      text NOT NULL,
  price_version text NOT NULL,
  status        text NOT NULL CHECK (status IN ('succeeded', 'failed')),
  error_code    text CHECK (length(error_code) <= 50),
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, provider_id) REFERENCES model_providers (org_id, id) ON DELETE SET NULL (provider_id),
  FOREIGN KEY (org_id, issue_id) REFERENCES issues (org_id, id)
);
CREATE INDEX model_invocations_issue ON model_invocations (org_id, issue_id, id DESC);

-- +goose StatementBegin
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['model_providers','ai_budgets','ai_reservations','model_invocations'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I TO schoty_app
      USING (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)
      WITH CHECK (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;
-- +goose StatementEnd
GRANT SELECT, INSERT, UPDATE, DELETE ON model_providers, ai_budgets, ai_reservations, model_invocations TO schoty_app;

-- +goose Down
DROP TABLE model_invocations, ai_reservations, ai_budgets, model_providers;

-- +goose Up
-- Phase 0 tenancy foundation (P0-7). Every tenant-owned row carries org_id and
-- references its parents through composite (org_id, id) keys so a cross-org
-- relationship cannot be written even by a buggy query. RLS is defense in depth.

-- +goose StatementBegin
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'schoty_app') THEN
    CREATE ROLE schoty_app NOLOGIN NOSUPERUSER NOBYPASSRLS;
  END IF;
END $$;
-- +goose StatementEnd

CREATE TABLE organizations (
  id         uuid PRIMARY KEY DEFAULT uuidv7(),
  slug       text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  name       text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE projects (
  org_id     uuid NOT NULL REFERENCES organizations (id),
  id         uuid NOT NULL DEFAULT uuidv7(),
  key        text NOT NULL CHECK (key ~ '^[A-Z][A-Z0-9]{1,9}$'),
  name       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (org_id, id),
  UNIQUE (org_id, key)
);

CREATE TABLE project_counters (
  org_id      uuid NOT NULL,
  project_id  uuid NOT NULL,
  next_number bigint NOT NULL DEFAULT 1 CHECK (next_number > 0),
  PRIMARY KEY (project_id),
  FOREIGN KEY (org_id, project_id) REFERENCES projects (org_id, id)
);

CREATE TABLE issues (
  org_id     uuid NOT NULL,
  id         uuid NOT NULL DEFAULT uuidv7(),
  project_id uuid NOT NULL,
  number     bigint NOT NULL,
  title      text NOT NULL CHECK (length(title) BETWEEN 1 AND 500),
  version    bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  PRIMARY KEY (id),
  UNIQUE (org_id, id),
  UNIQUE (project_id, number),
  FOREIGN KEY (org_id, project_id) REFERENCES projects (org_id, id)
);
CREATE INDEX issues_list_idx ON issues (org_id, project_id, deleted_at, updated_at, id);

-- Durable event stream written in the same transaction as the change it describes.
CREATE TABLE outbox_events (
  seq           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id        uuid NOT NULL REFERENCES organizations (id),
  event_id      uuid NOT NULL UNIQUE DEFAULT uuidv7(),
  type          text NOT NULL,
  resource_type text NOT NULL,
  resource_id   uuid NOT NULL,
  version       bigint,
  occurred_at   timestamptz NOT NULL DEFAULT now(),
  payload       jsonb NOT NULL DEFAULT '{}' CHECK (pg_column_size(payload) <= 8192)
);
CREATE INDEX outbox_events_org_seq_idx ON outbox_events (org_id, seq);

CREATE TABLE saved_views (
  org_id  uuid NOT NULL REFERENCES organizations (id),
  id      uuid NOT NULL DEFAULT uuidv7(),
  name    text NOT NULL,
  version bigint NOT NULL DEFAULT 1,
  PRIMARY KEY (id),
  UNIQUE (org_id, id)
);

-- Manual rank per view. COLLATE "C" gives the byte ordering internal/rank relies on.
CREATE TABLE board_ranks (
  org_id   uuid NOT NULL,
  view_id  uuid NOT NULL,
  issue_id uuid NOT NULL,
  rank     text COLLATE "C" NOT NULL CHECK (rank ~ '^[0-9A-Za-z]*[1-9A-Za-z]$'),
  PRIMARY KEY (view_id, issue_id),
  UNIQUE (view_id, rank),
  FOREIGN KEY (org_id, view_id) REFERENCES saved_views (org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, issue_id) REFERENCES issues (org_id, id)
);

-- Row-level security keyed on a transaction-local setting set by the repository layer:
--   SELECT set_config('schoty.org_id', $1, true)
-- Unset => no rows. The app role is not the table owner, so policies always apply.
-- +goose StatementBegin
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['projects','project_counters','issues','outbox_events','saved_views','board_ranks'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
      USING (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)
      WITH CHECK (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)$p$, t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO schoty_app', t);
  END LOOP;
END $$;
-- +goose StatementEnd
-- Organizations: the app role sees only the scoped org. Listing a user's orgs before a
-- scope exists goes through membership lookup added in P1-3, not a broad grant.
ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE organizations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON organizations
  USING (id = NULLIF(current_setting('schoty.org_id', true), '')::uuid);
GRANT SELECT ON organizations TO schoty_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO schoty_app;

-- +goose Down
DROP TABLE board_ranks, saved_views, outbox_events, issues, project_counters, projects, organizations;

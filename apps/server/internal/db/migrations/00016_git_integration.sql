-- +goose Up
-- GitHub integration (P5-1, ADRs 0006 and 0032). Credentials and webhook secrets are
-- AES-GCM sealed under the instance master key; raw webhook payloads are never stored.

CREATE TABLE git_connections (
  org_id                 uuid NOT NULL REFERENCES organizations (id),
  id                     uuid NOT NULL DEFAULT uuidv7(),
  name                   text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  kind                   text NOT NULL CHECK (kind IN ('pat', 'app')),
  base_url               text NOT NULL CHECK (base_url ~ '^https://[^/?#@]+(/[^?#]*)?$'),
  credential             bytea NOT NULL,
  app_id                 bigint CHECK (app_id > 0),
  installation_id        bigint CHECK (installation_id > 0),
  webhook_secret         bytea NOT NULL,
  poll_interval_seconds  integer NOT NULL DEFAULT 300 CHECK (poll_interval_seconds BETWEEN 60 AND 86400),
  paused                 boolean NOT NULL DEFAULT false,
  last_ok_at             timestamptz,
  last_error             text CHECK (length(last_error) <= 500),
  created_by             uuid NOT NULL REFERENCES users (id),
  created_at             timestamptz NOT NULL DEFAULT now(),
  version                bigint NOT NULL DEFAULT 1,
  PRIMARY KEY (org_id, id),
  CHECK ((kind = 'app') = (app_id IS NOT NULL AND installation_id IS NOT NULL))
);

CREATE TABLE git_repositories (
  org_id             uuid NOT NULL,
  id                 uuid NOT NULL DEFAULT uuidv7(),
  connection_id      uuid NOT NULL,
  provider_repo_id   bigint NOT NULL CHECK (provider_repo_id > 0),
  full_name          text NOT NULL CHECK (length(full_name) BETWEEN 3 AND 200),
  html_url           text NOT NULL CHECK (html_url ~ '^https://'),
  pulls_etag         text,
  commits_etag       text,
  commits_since      timestamptz,
  next_poll_at       timestamptz NOT NULL DEFAULT now(),
  rate_limited_until timestamptz,
  last_polled_at     timestamptz,
  last_error         text CHECK (length(last_error) <= 500),
  created_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, connection_id, provider_repo_id),
  FOREIGN KEY (org_id, connection_id) REFERENCES git_connections (org_id, id) ON DELETE CASCADE
);
CREATE INDEX git_repositories_due ON git_repositories (next_poll_at);

CREATE TABLE project_repositories (
  org_id        uuid NOT NULL,
  project_id    uuid NOT NULL,
  repository_id uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, project_id, repository_id),
  FOREIGN KEY (org_id, project_id) REFERENCES projects (org_id, id),
  FOREIGN KEY (org_id, repository_id) REFERENCES git_repositories (org_id, id) ON DELETE CASCADE
);
CREATE INDEX project_repositories_repo ON project_repositories (org_id, repository_id);

CREATE TABLE git_links (
  org_id            uuid NOT NULL,
  id                uuid NOT NULL DEFAULT uuidv7(),
  issue_id          uuid NOT NULL,
  repository_id     uuid NOT NULL,
  kind              text NOT NULL CHECK (kind IN ('pull_request', 'commit')),
  remote_id         text NOT NULL CHECK (remote_id ~ '^([1-9][0-9]{0,9}|[0-9a-f]{40})$'),
  url               text NOT NULL CHECK (url ~ '^https://'),
  title             text NOT NULL CHECK (length(title) <= 300),
  state             text CHECK (state IN ('open', 'draft', 'closed', 'merged')),
  head_sha          text CHECK (head_sha ~ '^[0-9a-f]{40}$'),
  ci_status         text CHECK (ci_status IN ('success', 'failure', 'pending')),
  source            text NOT NULL CHECK (source IN ('explicit', 'key')),
  created_by        uuid REFERENCES users (id),
  remote_updated_at timestamptz,
  refreshed_at      timestamptz NOT NULL DEFAULT now(),
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, issue_id, repository_id, kind, remote_id),
  FOREIGN KEY (org_id, issue_id) REFERENCES issues (org_id, id),
  FOREIGN KEY (org_id, repository_id) REFERENCES git_repositories (org_id, id) ON DELETE CASCADE
);
CREATE INDEX git_links_remote ON git_links (org_id, repository_id, kind, remote_id);
CREATE INDEX git_links_sha ON git_links (org_id, repository_id, head_sha);

-- Webhook replay protection: a delivery id is processed once per connection.
CREATE TABLE git_deliveries (
  org_id        uuid NOT NULL,
  connection_id uuid NOT NULL,
  delivery_id   text NOT NULL CHECK (delivery_id ~ '^[0-9a-fA-F-]{8,64}$'),
  received_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, connection_id, delivery_id),
  FOREIGN KEY (org_id, connection_id) REFERENCES git_connections (org_id, id) ON DELETE CASCADE
);
CREATE INDEX git_deliveries_age ON git_deliveries (received_at);

-- +goose StatementBegin
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['git_connections','git_repositories','project_repositories','git_links','git_deliveries'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I TO schoty_app
      USING (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)
      WITH CHECK (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;
-- +goose StatementEnd
GRANT SELECT, INSERT, UPDATE, DELETE ON git_connections, git_repositories, project_repositories, git_links, git_deliveries TO schoty_app;

-- The poller finds due repositories across organizations, then works inside each
-- organization's scope. Only identifiers leave this function.
-- +goose StatementBegin
CREATE FUNCTION due_git_repositories(max_rows integer) RETURNS TABLE (org_id uuid, id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
  SELECT r.org_id, r.id FROM git_repositories r
  JOIN git_connections c ON (c.org_id, c.id) = (r.org_id, r.connection_id)
  WHERE NOT c.paused AND r.next_poll_at <= now() AND (r.rate_limited_until IS NULL OR r.rate_limited_until <= now())
  ORDER BY r.next_poll_at LIMIT max_rows
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION due_git_repositories(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION due_git_repositories(integer) TO schoty_app;

-- +goose Down
DROP FUNCTION due_git_repositories(integer);
DROP TABLE git_deliveries, git_links, project_repositories, git_repositories, git_connections;

-- +goose Up
-- V6-2 plugins (ADR 0053). An install is a reviewed manifest with its own service
-- identity (grants only on the chosen projects), API token, sealed webhook secret and
-- configuration. Uninstalling keeps a tombstone (no secret, no config, no deliveries) so
-- the identity stays plugin-managed and cannot be reused. Deliveries keep status only.
CREATE TABLE plugin_installs (
  org_id uuid NOT NULL REFERENCES organizations (id),
  id uuid NOT NULL DEFAULT uuidv7(),
  plugin_id text NOT NULL CHECK (char_length(plugin_id) BETWEEN 3 AND 200),
  manifest jsonb NOT NULL CHECK (pg_column_size(manifest) <= 65536),
  scopes text[] NOT NULL CHECK (cardinality(scopes) >= 1 AND scopes <@ ARRAY['issues:read', 'issues:write', 'agent', 'mcp']),
  events text[] NOT NULL CHECK (events <@ ARRAY['issue.created', 'issue.updated', 'issue.transitioned', 'issue.deleted', 'comment.created', 'plugin.ping']),
  grant_role text NOT NULL CHECK (grant_role IN ('viewer', 'contributor')),
  config jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(config) = 'object' AND pg_column_size(config) <= 65536),
  user_id uuid NOT NULL,
  token_id uuid NOT NULL,
  secret bytea,
  enabled boolean NOT NULL DEFAULT true,
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by uuid NOT NULL REFERENCES users (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  uninstalled_at timestamptz,
  PRIMARY KEY (id),
  UNIQUE (org_id, id),
  UNIQUE (org_id, user_id),
  FOREIGN KEY (org_id, user_id) REFERENCES service_identities (org_id, user_id),
  FOREIGN KEY (org_id, token_id) REFERENCES api_tokens (org_id, id),
  CHECK ((uninstalled_at IS NULL) = (secret IS NOT NULL))
);
CREATE UNIQUE INDEX plugin_installs_plugin ON plugin_installs (org_id, plugin_id) WHERE uninstalled_at IS NULL;

CREATE TABLE plugin_deliveries (
  org_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT uuidv7(),
  install_id uuid NOT NULL,
  event_type text NOT NULL CHECK (event_type IN ('issue.created', 'issue.updated', 'issue.transitioned', 'issue.deleted', 'comment.created', 'plugin.ping')),
  event_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL,
  project_id uuid,
  issue_id uuid,
  comment_id uuid,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'retrying', 'delivered', 'failed', 'dropped', 'skipped')),
  attempts integer NOT NULL DEFAULT 0,
  response_code integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (install_id, event_id),
  FOREIGN KEY (org_id, install_id) REFERENCES plugin_installs (org_id, id) ON DELETE CASCADE
);
CREATE INDEX plugin_deliveries_install ON plugin_deliveries (org_id, install_id, id DESC);

-- +goose StatementBegin
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['plugin_installs','plugin_deliveries'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I TO schoty_app
      USING (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)
      WITH CHECK (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;
-- +goose StatementEnd
GRANT SELECT, INSERT, UPDATE ON plugin_installs TO schoty_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON plugin_deliveries TO schoty_app;

-- +goose Down
-- Without the tables their identities would become ordinary service identities: revoke
-- their tokens and disable them first.
UPDATE api_tokens t SET revoked_at = coalesce(t.revoked_at, now()) FROM plugin_installs p WHERE (t.org_id, t.id) = (p.org_id, p.token_id);
UPDATE service_identities s SET disabled_at = coalesce(s.disabled_at, now()) FROM plugin_installs p WHERE (s.org_id, s.user_id) = (p.org_id, p.user_id);
UPDATE users u SET status = 'disabled' FROM plugin_installs p WHERE u.id = p.user_id;
DROP TABLE plugin_deliveries, plugin_installs;

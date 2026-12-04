-- +goose Up
-- Service identities and API tokens (V4-1, ADR 0044). A service identity is a user of
-- kind 'service' with one organization membership and no way to sign in; its name is the
-- user's display name. API tokens belong to one organization member (a person's own, or a
-- service identity's) and are stored only as SHA-256 hashes.
ALTER TABLE users ADD COLUMN kind text NOT NULL DEFAULT 'person' CHECK (kind IN ('person', 'service'));

CREATE TABLE service_identities (
  org_id      uuid NOT NULL REFERENCES organizations (id),
  user_id     uuid NOT NULL UNIQUE REFERENCES users (id),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 1000),
  created_by  uuid NOT NULL REFERENCES users (id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  disabled_at timestamptz,
  version     bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  PRIMARY KEY (org_id, user_id),
  FOREIGN KEY (org_id, user_id) REFERENCES org_memberships (org_id, user_id)
);

CREATE TABLE api_tokens (
  org_id       uuid NOT NULL REFERENCES organizations (id),
  id           uuid NOT NULL DEFAULT uuidv7(),
  user_id      uuid NOT NULL,
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  prefix       text NOT NULL CHECK (length(prefix) BETWEEN 12 AND 20),
  token_hash   bytea NOT NULL UNIQUE CHECK (length(token_hash) = 32),
  scopes       text[] NOT NULL CHECK (cardinality(scopes) >= 1 AND scopes <@ ARRAY['issues:read', 'issues:write', 'agent', 'mcp']),
  expires_at   timestamptz,
  last_used_at timestamptz,
  revoked_at   timestamptz,
  created_by   uuid NOT NULL REFERENCES users (id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  CHECK (expires_at IS NULL OR expires_at <= created_at + interval '366 days'),
  -- Leaving the organization deletes the member's tokens.
  FOREIGN KEY (org_id, user_id) REFERENCES org_memberships (org_id, user_id) ON DELETE CASCADE
);
CREATE INDEX api_tokens_owner ON api_tokens (org_id, user_id, id DESC);

-- +goose StatementBegin
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['service_identities','api_tokens'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I TO schoty_app
      USING (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)
      WITH CHECK (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;
-- +goose StatementEnd
GRANT SELECT, INSERT, UPDATE, DELETE ON service_identities, api_tokens TO schoty_app;

-- Bearer authentication happens before any organization scope; only what the request
-- needs leaves this function, and only for a live token of an active user.
-- +goose StatementBegin
CREATE FUNCTION api_token_principal(hash bytea)
RETURNS TABLE (id uuid, org_id uuid, user_id uuid, scopes text[], last_used_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
  SELECT t.id, t.org_id, t.user_id, t.scopes, t.last_used_at FROM api_tokens t JOIN users u ON u.id = t.user_id
  WHERE t.token_hash = hash AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at > now()) AND u.status = 'active'
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION api_token_principal(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION api_token_principal(bytea) TO schoty_app;

-- Automation rules may run as a service identity of the organization.
ALTER TABLE automation_rules ADD COLUMN run_as uuid;
ALTER TABLE automation_rules ADD CONSTRAINT automation_rules_run_as_fkey FOREIGN KEY (org_id, run_as) REFERENCES service_identities (org_id, user_id);
ALTER TABLE automation_rules DROP CONSTRAINT automation_rules_disabled_reason_check;
ALTER TABLE automation_rules ADD CONSTRAINT automation_rules_disabled_reason_check
  CHECK (disabled_reason IN ('manual', 'owner_lost_access', 'invalid', 'run_as_lost_access'));

-- +goose Down
UPDATE automation_rules SET disabled_reason = 'owner_lost_access' WHERE disabled_reason = 'run_as_lost_access';
ALTER TABLE automation_rules DROP CONSTRAINT automation_rules_disabled_reason_check;
ALTER TABLE automation_rules ADD CONSTRAINT automation_rules_disabled_reason_check CHECK (disabled_reason IN ('manual', 'owner_lost_access', 'invalid'));
ALTER TABLE automation_rules DROP COLUMN run_as;
DROP FUNCTION api_token_principal(bytea);
DROP TABLE api_tokens, service_identities;
-- Service users keep no access: deleting their memberships cascades to team memberships,
-- project grants and other per-member rows, so after another upgrade (kind 'person' by
-- default) they cannot reappear as disabled person members holding roles (V4-8 L6).
DELETE FROM org_memberships WHERE user_id IN (SELECT id FROM users WHERE kind = 'service');
UPDATE users SET status = 'disabled' WHERE kind = 'service';
ALTER TABLE users DROP COLUMN kind;

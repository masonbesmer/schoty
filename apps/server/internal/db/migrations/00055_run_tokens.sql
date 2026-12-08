-- +goose Up
-- AP-2 (ADR 0078): run tokens. A token bound to an agent run's claim (run and fence) is
-- valid only while that claim holds the run, only for the Schoty MCP tools the approved
-- plan grants (run_tools) and only in the run's project; plan_hash is the payload hash of
-- the approved plan, recorded with every write.
ALTER TABLE api_tokens ADD COLUMN run_id uuid, ADD COLUMN run_fence bigint, ADD COLUMN run_tools text[], ADD COLUMN plan_hash bytea,
  ADD CONSTRAINT api_tokens_run_fkey FOREIGN KEY (org_id, run_id) REFERENCES agent_runs (org_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT api_tokens_run_check CHECK ((run_id IS NULL) = (run_fence IS NULL) AND (run_id IS NULL) = (run_tools IS NULL)
    AND (run_id IS NULL) = (plan_hash IS NULL) AND (plan_hash IS NULL OR length(plan_hash) = 32));
CREATE INDEX api_tokens_run ON api_tokens (org_id, run_id) WHERE run_id IS NOT NULL;

DROP FUNCTION api_token_principal(bytea);
-- +goose StatementBegin
CREATE FUNCTION api_token_principal(hash bytea)
RETURNS TABLE (id uuid, org_id uuid, user_id uuid, scopes text[], last_used_at timestamptz,
  run_id uuid, run_project uuid, run_tools text[], plan_hash bytea)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
  SELECT t.id, t.org_id, t.user_id, t.scopes, t.last_used_at, t.run_id, r.project_id, t.run_tools, t.plan_hash
  FROM api_tokens t JOIN users u ON u.id = t.user_id
  LEFT JOIN agent_runs r ON r.org_id = t.org_id AND r.id = t.run_id
  WHERE t.token_hash = hash AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at > now()) AND u.status = 'active'
    AND (t.run_id IS NULL OR r.fence = t.run_fence AND r.state IN ('leased', 'running', 'waiting_approval') AND r.lease_expires_at > now())
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION api_token_principal(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION api_token_principal(bytea) TO schoty_app;

-- +goose Down
DROP FUNCTION api_token_principal(bytea);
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
DELETE FROM api_tokens WHERE run_id IS NOT NULL;
ALTER TABLE api_tokens DROP COLUMN run_id, DROP COLUMN run_fence, DROP COLUMN run_tools, DROP COLUMN plan_hash;

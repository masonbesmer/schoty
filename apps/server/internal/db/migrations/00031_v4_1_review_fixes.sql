-- +goose Up
-- V4-1 review fixes (ADR 0044).
-- A rule's runAs takes effect only when it is published: each published version records
-- the service identity it runs as; automation_rules.run_as is the draft's.
ALTER TABLE automation_rule_versions ADD COLUMN run_as uuid;
ALTER TABLE automation_rule_versions ADD CONSTRAINT automation_rule_versions_run_as_fkey
  FOREIGN KEY (org_id, run_as) REFERENCES service_identities (org_id, user_id);
UPDATE automation_rule_versions v SET run_as = r.run_as FROM automation_rules r
  WHERE (r.org_id, r.id, r.published_version) = (v.org_id, v.rule_id, v.number) AND r.run_as IS NOT NULL;

-- A password reset signs the account out everywhere, including its API tokens in every
-- organization; account code runs outside any organization scope.
-- +goose StatementBegin
CREATE FUNCTION revoke_user_api_tokens(target uuid) RETURNS integer
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
  WITH r AS (UPDATE api_tokens SET revoked_at = now() WHERE user_id = target AND revoked_at IS NULL RETURNING 1)
  SELECT count(*)::integer FROM r
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION revoke_user_api_tokens(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION revoke_user_api_tokens(uuid) TO schoty_app;

-- +goose Down
DROP FUNCTION revoke_user_api_tokens(uuid);
ALTER TABLE automation_rule_versions DROP COLUMN run_as;

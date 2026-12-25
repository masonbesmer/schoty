-- +goose Up
-- ADR 0201: a person's own API token may have the settings scope. The service refuses it for service identities.
ALTER TABLE api_tokens DROP CONSTRAINT api_tokens_scopes_check;
ALTER TABLE api_tokens ADD CONSTRAINT api_tokens_scopes_check
  CHECK (cardinality(scopes) >= 1 AND scopes <@ ARRAY['issues:read', 'issues:write', 'agent', 'mcp', 'settings']);

-- +goose Down
-- Tokens lose the scope; one that had nothing else is removed. api_tokens forces row-level security with a policy only
-- for the app role; lift it for this change (as 00182 does).
ALTER TABLE api_tokens NO FORCE ROW LEVEL SECURITY;
DELETE FROM api_tokens WHERE scopes <@ ARRAY['settings'];
UPDATE api_tokens SET scopes = array_remove(scopes, 'settings') WHERE 'settings' = ANY (scopes);
ALTER TABLE api_tokens FORCE ROW LEVEL SECURITY;
ALTER TABLE api_tokens DROP CONSTRAINT api_tokens_scopes_check;
ALTER TABLE api_tokens ADD CONSTRAINT api_tokens_scopes_check
  CHECK (cardinality(scopes) >= 1 AND scopes <@ ARRAY['issues:read', 'issues:write', 'agent', 'mcp']);

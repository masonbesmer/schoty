-- +goose Up
-- ADR 0182: the API moved from /api/v2 to /api/v4. A plugin built for API version 2 calls /api/v2, which answers
-- 410 now: disable it and its service identity, as 00060 did for API version 1. It is installed again with an
-- apiVersion 4 manifest. plugin_installs forces row-level security with a policy only for the app role; lift it
-- for this update (as 00062 does).
ALTER TABLE plugin_installs NO FORCE ROW LEVEL SECURITY;
UPDATE users u SET status = 'disabled', updated_at = now() FROM plugin_installs p
WHERE u.id = p.user_id AND p.uninstalled_at IS NULL AND p.enabled AND p.manifest->>'apiVersion' = '2';
UPDATE plugin_installs SET enabled = false, version = version + 1, updated_at = now()
WHERE uninstalled_at IS NULL AND enabled AND manifest->>'apiVersion' = '2';
ALTER TABLE plugin_installs FORCE ROW LEVEL SECURITY;

-- +goose Down
-- Nothing to undo: which plugins were enabled is not kept, and an administrator enables them again.
SELECT 1;

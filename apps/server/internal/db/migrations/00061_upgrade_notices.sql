-- +goose Up
-- V20-2 upgrade notices (ADR 0083). One row per person and notice key; the web and iOS apps
-- show a banner for it until it is dismissed or 30 days pass. User-level like
-- user_preferences (00047): no workspace, no row-level security, removed with the user.
CREATE TABLE upgrade_notices (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  key          text NOT NULL CHECK (key ~ '^[a-z0-9][a-z0-9.-]*$' AND length(key) <= 64),
  created_at   timestamptz NOT NULL DEFAULT now(),
  dismissed_at timestamptz,
  UNIQUE (user_id, key)
);
GRANT SELECT, UPDATE (dismissed_at) ON upgrade_notices TO schoty_app;

-- The 2.0 notice goes to active instance administrators and to owners and admins of any
-- workspace that is not deleted. Former team leads get theirs from team removal (V20-3).
INSERT INTO upgrade_notices (user_id, key)
SELECT u.id, 'workspaces-2.0' FROM users u
WHERE u.status = 'active' AND (u.is_instance_admin OR EXISTS (
  SELECT FROM workspace_memberships m JOIN workspaces w ON w.id = m.workspace_id
  WHERE m.user_id = u.id AND m.role IN ('owner', 'admin') AND w.deleted_at IS NULL));

-- +goose Down
DROP TABLE upgrade_notices;

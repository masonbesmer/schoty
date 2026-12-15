-- +goose Up
-- Who deleted a workspace (ADR 0104, QA A03-13): instance administrators see it on /admin beside
-- deleted_at before they restore or purge. A delete sets it, a restore clears it. A workspace
-- deleted before this migration takes the actor of its latest workspace.deleted audit event.
ALTER TABLE workspaces ADD COLUMN deleted_by uuid REFERENCES users (id) ON DELETE SET NULL,
  ADD CONSTRAINT workspaces_deleted_by_when_deleted CHECK (deleted_by IS NULL OR deleted_at IS NOT NULL);
GRANT UPDATE (deleted_by) ON workspaces TO schoty_app;

ALTER TABLE workspaces NO FORCE ROW LEVEL SECURITY;
ALTER TABLE audit_events NO FORCE ROW LEVEL SECURITY;
UPDATE workspaces w SET deleted_by = (
  SELECT a.actor_user_id FROM audit_events a
  WHERE a.workspace_id = w.id AND a.action = 'workspace.deleted'
  ORDER BY a.occurred_at DESC, a.id DESC LIMIT 1)
WHERE w.deleted_at IS NOT NULL;
ALTER TABLE workspaces FORCE ROW LEVEL SECURITY;
ALTER TABLE audit_events FORCE ROW LEVEL SECURITY;

-- +goose Down
ALTER TABLE workspaces DROP COLUMN deleted_by;

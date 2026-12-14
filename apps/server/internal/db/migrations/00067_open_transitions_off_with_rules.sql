-- +goose Up
-- ADR 0097 (amends ADR 0093): open transitions are off where rules exist. A rule (condition or validator, which carry
-- required fields, roles and approvals) guards only its own from→to pair, so with open transitions an issue can reach
-- the guarded status through another one. Every workflow that is still open and whose latest published version, or a
-- version a project type is bound to, has a transition with a condition or a validator is closed here; its revision is
-- bumped so open editors reload. Drafts are not in force and are left to publication, which closes the workflow when the
-- version it publishes brings the first rules. Owners can turn the setting on again in Settings › Workflows, which then
-- warns. Row-level security is lifted as in 00063.
ALTER TABLE workflows NO FORCE ROW LEVEL SECURITY;
ALTER TABLE workflow_versions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE project_type_configs NO FORCE ROW LEVEL SECURITY;

UPDATE workflows w SET open_transitions = false, revision = w.revision + 1
WHERE w.open_transitions AND EXISTS (
  SELECT 1 FROM workflow_versions v
  WHERE (v.workspace_id, v.workflow_id) = (w.workspace_id, w.id)
    AND (v.version = w.latest_version OR EXISTS (
      SELECT 1 FROM project_type_configs t
      WHERE (t.workspace_id, t.workflow_id, t.workflow_version) = (v.workspace_id, v.workflow_id, v.version)))
    AND jsonb_path_exists(v.definition, '$.transitions[*] ? (@.condition != null || @.validator != null)'));

ALTER TABLE workflows FORCE ROW LEVEL SECURITY;
ALTER TABLE workflow_versions FORCE ROW LEVEL SECURITY;
ALTER TABLE project_type_configs FORCE ROW LEVEL SECURITY;

-- +goose Down
-- Which workflows were open before is not recorded, and reopening them all would undo the guard; nothing changes.
SELECT 1;

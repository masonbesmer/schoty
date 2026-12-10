-- +goose Up
-- V20-3 (ADR 0083): teams are removed. Team access becomes direct project grants, former
-- team leads get the 2.0 notice, team views become their owner's personal views, then the
-- team tables and columns go. The owner may lack BYPASSRLS, so row-level security is lifted
-- on the tables read and written here for the length of this transaction (as 00004 does).
ALTER TABLE workspaces NO FORCE ROW LEVEL SECURITY;
ALTER TABLE workspace_memberships NO FORCE ROW LEVEL SECURITY;
ALTER TABLE projects NO FORCE ROW LEVEL SECURITY;
ALTER TABLE project_grants NO FORCE ROW LEVEL SECURITY;
ALTER TABLE team_memberships NO FORCE ROW LEVEL SECURITY;
ALTER TABLE plugin_installs NO FORCE ROW LEVEL SECURITY;
ALTER TABLE saved_views NO FORCE ROW LEVEL SECURITY;
ALTER TABLE audit_events NO FORCE ROW LEVEL SECURITY;

-- Each non-guest member's grant becomes the role access.Project.EffectiveRole gave them
-- through teams: manager when leading the owning team, else the highest of their direct
-- grant and the grants of teams they belong to, else contributor when in the owning team.
-- A direct grant already at that role is left alone, so nobody gains or loses access.
-- Guests (never given team access) and plugin identities (direct grants only, ADR 0053)
-- are skipped.
CREATE TEMP TABLE adr0083_grants ON COMMIT DROP AS
SELECT * FROM (
  SELECT m.workspace_id, p.id AS project_id, m.user_id, direct.id AS direct_id, direct.role AS direct_role,
    CASE WHEN own.role = 'lead' THEN 'manager'
      WHEN best.role IS NOT NULL THEN best.role
      WHEN own.role = 'member' THEN 'contributor' END AS role
  FROM workspace_memberships m
  JOIN projects p ON p.workspace_id = m.workspace_id
  LEFT JOIN team_memberships own ON own.workspace_id = p.workspace_id AND own.team_id = p.owning_team_id
    AND own.user_id = m.user_id
  LEFT JOIN project_grants direct ON direct.workspace_id = p.workspace_id AND direct.project_id = p.id
    AND direct.user_id = m.user_id
  LEFT JOIN LATERAL (
    SELECT g.role FROM project_grants g
    WHERE g.workspace_id = p.workspace_id AND g.project_id = p.id AND (g.user_id = m.user_id OR g.team_id IN (
      SELECT tm.team_id FROM team_memberships tm WHERE tm.workspace_id = m.workspace_id AND tm.user_id = m.user_id))
    ORDER BY array_position(ARRAY['viewer', 'guest-commenter', 'contributor', 'manager'], g.role) DESC LIMIT 1
  ) best ON true
  WHERE m.role <> 'guest'
    AND NOT EXISTS (SELECT FROM plugin_installs pi WHERE pi.workspace_id = m.workspace_id AND pi.user_id = m.user_id)
) c
WHERE role IS NOT NULL AND role IS DISTINCT FROM direct_role;

UPDATE project_grants g SET role = c.role FROM adr0083_grants c WHERE g.id = c.direct_id;
INSERT INTO project_grants (workspace_id, project_id, user_id, role)
SELECT workspace_id, project_id, user_id, role FROM adr0083_grants WHERE direct_id IS NULL;
INSERT INTO audit_events (workspace_id, action, target_type, target_id, details)
SELECT workspace_id, 'project.grant_created', 'project', project_id::text,
  jsonb_strip_nulls(jsonb_build_object('reason', 'adr-0083', 'userId', user_id, 'role', role, 'previousRole', direct_role))
FROM adr0083_grants;
-- Grant lists are tagged with the project version.
UPDATE projects p SET version = p.version + 1
WHERE EXISTS (SELECT FROM adr0083_grants c WHERE c.workspace_id = p.workspace_id AND c.project_id = p.id);

-- Former team leads of a workspace that is not deleted get the 2.0 notice (00061 gave it to
-- instance administrators and workspace owners and admins).
INSERT INTO upgrade_notices (user_id, key)
SELECT DISTINCT tm.user_id, 'workspaces-2.0' FROM team_memberships tm
JOIN users u ON u.id = tm.user_id
JOIN workspaces w ON w.id = tm.workspace_id
WHERE tm.role = 'lead' AND u.status = 'active' AND w.deleted_at IS NULL
ON CONFLICT (user_id, key) DO NOTHING;

-- Team views become their owner's personal views: access narrows, never widens.
UPDATE saved_views SET scope = 'personal', team_id = NULL, version = version + 1 WHERE scope = 'team';

-- Dropping a column drops its indexes, foreign keys and the checks that name it.
DELETE FROM project_grants WHERE team_id IS NOT NULL;
ALTER TABLE project_grants DROP COLUMN team_id;
ALTER TABLE project_grants ALTER COLUMN user_id SET NOT NULL;
ALTER TABLE projects DROP COLUMN owning_team_id;
ALTER TABLE saved_views DROP COLUMN team_id;
ALTER TABLE saved_views DROP CONSTRAINT saved_views_scope_check;
ALTER TABLE saved_views ADD CONSTRAINT saved_views_scope_check CHECK (scope IN ('personal', 'project', 'workspace'));
ALTER TABLE saved_views ADD CONSTRAINT saved_views_check CHECK ((scope = 'project') = (project_id IS NOT NULL));
DROP TABLE team_memberships, teams;

ALTER TABLE workspaces FORCE ROW LEVEL SECURITY;
ALTER TABLE workspace_memberships FORCE ROW LEVEL SECURITY;
ALTER TABLE projects FORCE ROW LEVEL SECURITY;
ALTER TABLE project_grants FORCE ROW LEVEL SECURITY;
ALTER TABLE plugin_installs FORCE ROW LEVEL SECURITY;
ALTER TABLE saved_views FORCE ROW LEVEL SECURITY;
ALTER TABLE audit_events FORCE ROW LEVEL SECURITY;

-- +goose Down
-- Team data cannot come back. Down recreates the structure in a valid state: one empty
-- "General" team per workspace owns all of its projects. The converted direct grants stay,
-- so everyone keeps the access they had; team views stay personal.
ALTER TABLE workspaces NO FORCE ROW LEVEL SECURITY;
ALTER TABLE projects NO FORCE ROW LEVEL SECURITY;

CREATE TABLE teams (
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  slug         text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  version      bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, slug)
);
CREATE TABLE team_memberships (
  workspace_id uuid NOT NULL,
  team_id      uuid NOT NULL,
  user_id      uuid NOT NULL,
  role         text NOT NULL CHECK (role IN ('lead', 'member')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, team_id, user_id),
  FOREIGN KEY (workspace_id, team_id) REFERENCES teams (workspace_id, id),
  FOREIGN KEY (workspace_id, user_id) REFERENCES workspace_memberships (workspace_id, user_id) ON DELETE CASCADE
);
CREATE INDEX team_memberships_user_idx ON team_memberships (workspace_id, user_id, team_id);

INSERT INTO teams (workspace_id, slug, name) SELECT id, 'general', 'General' FROM workspaces;
ALTER TABLE projects ADD COLUMN owning_team_id uuid,
  ADD CONSTRAINT projects_owning_team_fk FOREIGN KEY (workspace_id, owning_team_id) REFERENCES teams (workspace_id, id);
UPDATE projects p SET owning_team_id = t.id FROM teams t WHERE t.workspace_id = p.workspace_id;
ALTER TABLE projects ALTER COLUMN owning_team_id SET NOT NULL;
CREATE INDEX projects_owning_team_idx ON projects (workspace_id, owning_team_id);
ALTER TABLE projects FORCE ROW LEVEL SECURITY;
ALTER TABLE workspaces FORCE ROW LEVEL SECURITY;

-- +goose StatementBegin
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['teams', 'team_memberships'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
      USING (workspace_id = NULLIF(current_setting('schoty.workspace_id', true), '')::uuid)
      WITH CHECK (workspace_id = NULLIF(current_setting('schoty.workspace_id', true), '')::uuid)$p$, t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO schoty_app', t);
  END LOOP;
END $$;
-- +goose StatementEnd

ALTER TABLE project_grants ALTER COLUMN user_id DROP NOT NULL,
  ADD COLUMN team_id uuid,
  ADD CONSTRAINT project_grants_check CHECK ((user_id IS NULL) <> (team_id IS NULL)),
  ADD FOREIGN KEY (workspace_id, team_id) REFERENCES teams (workspace_id, id),
  ADD UNIQUE (workspace_id, project_id, team_id);
CREATE INDEX project_grants_team_idx ON project_grants (workspace_id, team_id) WHERE team_id IS NOT NULL;

ALTER TABLE saved_views DROP CONSTRAINT saved_views_check, DROP CONSTRAINT saved_views_scope_check,
  ADD COLUMN team_id uuid,
  ADD FOREIGN KEY (workspace_id, team_id) REFERENCES teams (workspace_id, id),
  ADD CONSTRAINT saved_views_scope_check CHECK (scope IN ('personal', 'team', 'project', 'workspace')),
  ADD CONSTRAINT saved_views_check CHECK ((scope = 'team') = (team_id IS NOT NULL) AND (scope = 'project') = (project_id IS NOT NULL));

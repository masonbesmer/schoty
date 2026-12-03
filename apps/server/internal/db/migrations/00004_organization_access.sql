-- +goose Up
ALTER TABLE organizations ADD COLUMN version bigint NOT NULL DEFAULT 1 CHECK (version > 0);

CREATE TABLE org_memberships (
  org_id     uuid NOT NULL REFERENCES organizations (id),
  user_id    uuid NOT NULL REFERENCES users (id),
  role       text NOT NULL CHECK (role IN ('owner', 'admin', 'member', 'guest')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, user_id)
);
CREATE INDEX org_memberships_user_idx ON org_memberships (user_id, org_id);

CREATE TABLE teams (
  org_id     uuid NOT NULL REFERENCES organizations (id),
  id         uuid PRIMARY KEY DEFAULT uuidv7(),
  slug       text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  name       text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  version    bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, slug)
);

CREATE TABLE team_memberships (
  org_id     uuid NOT NULL,
  team_id    uuid NOT NULL,
  user_id    uuid NOT NULL,
  role       text NOT NULL CHECK (role IN ('lead', 'member')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, team_id, user_id),
  FOREIGN KEY (org_id, team_id) REFERENCES teams (org_id, id),
  FOREIGN KEY (org_id, user_id) REFERENCES org_memberships (org_id, user_id) ON DELETE CASCADE
);
CREATE INDEX team_memberships_user_idx ON team_memberships (org_id, user_id, team_id);

ALTER TABLE projects
  ADD COLUMN owning_team_id uuid,
  ADD COLUMN slug text CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  ADD COLUMN visibility text NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'organization')),
  ADD COLUMN archived_at timestamptz,
  ADD COLUMN version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  ADD CONSTRAINT projects_owning_team_fk FOREIGN KEY (org_id, owning_team_id) REFERENCES teams (org_id, id),
  ADD UNIQUE (org_id, slug);

-- The migration owner needs to see pre-existing rows during this transaction.
ALTER TABLE projects NO FORCE ROW LEVEL SECURITY;
INSERT INTO teams (org_id, slug, name)
SELECT DISTINCT org_id, 'general', 'General' FROM projects;
UPDATE projects p SET owning_team_id = t.id, slug = lower(p.key)
FROM teams t WHERE t.org_id = p.org_id;
ALTER TABLE projects ALTER COLUMN owning_team_id SET NOT NULL, ALTER COLUMN slug SET NOT NULL;
ALTER TABLE projects FORCE ROW LEVEL SECURITY;
CREATE INDEX projects_owning_team_idx ON projects (org_id, owning_team_id);

CREATE TABLE project_grants (
  org_id     uuid NOT NULL,
  id         uuid PRIMARY KEY DEFAULT uuidv7(),
  project_id uuid NOT NULL,
  user_id    uuid,
  team_id    uuid,
  role       text NOT NULL CHECK (role IN ('manager', 'contributor', 'viewer', 'guest-commenter')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((user_id IS NULL) <> (team_id IS NULL)),
  FOREIGN KEY (org_id, project_id) REFERENCES projects (org_id, id),
  FOREIGN KEY (org_id, user_id) REFERENCES org_memberships (org_id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, team_id) REFERENCES teams (org_id, id),
  UNIQUE (org_id, project_id, user_id),
  UNIQUE (org_id, project_id, team_id)
);
CREATE INDEX project_grants_user_idx ON project_grants (org_id, user_id) WHERE user_id IS NOT NULL;
CREATE INDEX project_grants_team_idx ON project_grants (org_id, team_id) WHERE team_id IS NOT NULL;

-- +goose StatementBegin
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['org_memberships','teams','team_memberships','project_grants'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
      USING (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)
      WITH CHECK (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)$p$, t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO schoty_app', t);
  END LOOP;
END $$;
-- +goose StatementEnd

-- Pre-scope discovery permits only a principal's own memberships, for SELECT only.
-- An organization scope, when present, always takes precedence.
CREATE POLICY own_memberships ON org_memberships FOR SELECT TO schoty_app USING (
  NULLIF(current_setting('schoty.org_id', true), '') IS NULL
  AND user_id = NULLIF(current_setting('schoty.user_id', true), '')::uuid
);
CREATE POLICY member_discovery ON organizations FOR SELECT TO schoty_app USING (
  NULLIF(current_setting('schoty.org_id', true), '') IS NULL
  AND EXISTS (SELECT FROM org_memberships m WHERE m.org_id = organizations.id)
);
GRANT INSERT (id, slug, name), UPDATE (name, version) ON organizations TO schoty_app;

ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_events FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_scope ON audit_events TO schoty_app
  USING (org_id IS NOT DISTINCT FROM NULLIF(current_setting('schoty.org_id', true), '')::uuid)
  WITH CHECK (org_id IS NOT DISTINCT FROM NULLIF(current_setting('schoty.org_id', true), '')::uuid);

-- +goose Down
DROP POLICY audit_scope ON audit_events;
ALTER TABLE audit_events NO FORCE ROW LEVEL SECURITY;
ALTER TABLE audit_events DISABLE ROW LEVEL SECURITY;
REVOKE INSERT (id, slug, name), UPDATE (name, version) ON organizations FROM schoty_app;
DROP POLICY member_discovery ON organizations;
DROP TABLE project_grants, team_memberships, org_memberships;
DROP INDEX projects_owning_team_idx;
ALTER TABLE projects DROP COLUMN owning_team_id, DROP COLUMN slug,
  DROP COLUMN visibility, DROP COLUMN archived_at, DROP COLUMN version;
DROP TABLE teams;
ALTER TABLE organizations DROP COLUMN version;

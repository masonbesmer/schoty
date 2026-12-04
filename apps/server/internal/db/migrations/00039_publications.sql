-- +goose Up
-- V6-1 public boards (ADR 0052). Organizations choose who may publish; a publication is
-- one project's explicit issue list and field allowlist behind a random token (only its
-- SHA-256 is stored) and an optional instance-wide slug. Deletion is soft so event
-- delivery can still check the project.
ALTER TABLE organizations ADD COLUMN public_boards text NOT NULL DEFAULT 'off'
  CHECK (public_boards IN ('off', 'admins', 'managers'));
GRANT UPDATE (public_boards) ON organizations TO schoty_app;

CREATE TABLE publications (
  org_id uuid NOT NULL REFERENCES organizations (id),
  id uuid NOT NULL DEFAULT uuidv7(),
  project_id uuid NOT NULL,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  layout text NOT NULL CHECK (layout IN ('board', 'list')),
  fields text[] NOT NULL CHECK (fields <@ ARRAY['key', 'status', 'priority', 'labels', 'startDate', 'dueDate', 'assignees']),
  issue_ids uuid[] NOT NULL CHECK (cardinality(issue_ids) <= 500),
  token_hash bytea NOT NULL UNIQUE CHECK (length(token_hash) = 32),
  slug text CHECK (slug ~ '^[a-z0-9-]{3,40}$'),
  indexable boolean NOT NULL DEFAULT false,
  publisher_id uuid NOT NULL REFERENCES users (id),
  active boolean NOT NULL DEFAULT true,
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  PRIMARY KEY (id),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, project_id) REFERENCES projects (org_id, id)
);
CREATE UNIQUE INDEX publications_slug ON publications (slug) WHERE deleted_at IS NULL;
CREATE INDEX publications_project ON publications (org_id, project_id, id) WHERE deleted_at IS NULL;
ALTER TABLE publications ENABLE ROW LEVEL SECURITY;
ALTER TABLE publications FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON publications TO schoty_app
  USING (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON publications TO schoty_app;

-- An anonymous request has no organization scope yet: only the organization and id of a
-- live publication leave this function. Every other check runs under the organization's
-- row-level security.
-- +goose StatementBegin
CREATE FUNCTION public_publication(hash bytea, public_slug text)
RETURNS TABLE (org_id uuid, id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
  SELECT p.org_id, p.id FROM publications p
  WHERE p.active AND p.deleted_at IS NULL AND (p.token_hash = hash OR p.slug = public_slug)
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION public_publication(bytea, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public_publication(bytea, text) TO schoty_app;

-- +goose Down
DROP FUNCTION public_publication(bytea, text);
DROP TABLE publications;
ALTER TABLE organizations DROP COLUMN public_boards;

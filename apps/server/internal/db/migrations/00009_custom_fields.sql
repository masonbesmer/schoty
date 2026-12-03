-- +goose Up
CREATE TABLE org_issue_types (
  org_id uuid NOT NULL REFERENCES organizations (id),
  key text NOT NULL CHECK (key ~ '^[a-z][a-z0-9-]{0,39}$'),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  icon text NOT NULL CHECK (icon ~ '^[a-z][a-z0-9-]{0,39}$'),
  version bigint NOT NULL DEFAULT 1,
  PRIMARY KEY (org_id, key)
);

ALTER TABLE organizations NO FORCE ROW LEVEL SECURITY;
INSERT INTO org_issue_types (org_id, key, name, icon)
SELECT o.id, t.key, t.name, t.key FROM organizations o CROSS JOIN issue_types t;
ALTER TABLE organizations FORCE ROW LEVEL SECURITY;
ALTER TABLE project_type_configs DROP CONSTRAINT project_type_configs_type_key_fkey,
  ADD FOREIGN KEY (org_id, type_key) REFERENCES org_issue_types (org_id, key),
  ADD COLUMN active boolean NOT NULL DEFAULT true;

-- +goose StatementBegin
CREATE FUNCTION seed_org_issue_types() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO org_issue_types (org_id, key, name, icon)
  SELECT NEW.id, key, name, key FROM issue_types;
  RETURN NEW;
END;
$$;
-- +goose StatementEnd
CREATE TRIGGER organization_issue_types AFTER INSERT ON organizations
FOR EACH ROW EXECUTE FUNCTION seed_org_issue_types();

CREATE TABLE custom_field_defs (
  org_id uuid NOT NULL REFERENCES organizations (id),
  id uuid NOT NULL DEFAULT uuidv7(),
  kind text NOT NULL CHECK (kind IN ('short-text','long-text','integer','decimal','boolean','date','datetime',
    'single-select','multi-select','user','multi-user','url')),
  definition jsonb NOT NULL CHECK (definition ? 'kind' AND definition->>'kind' = kind),
  version bigint NOT NULL DEFAULT 1,
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, id, kind)
);

CREATE TABLE field_bindings (
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  type_key text NOT NULL,
  field_id uuid NOT NULL,
  required boolean NOT NULL,
  default_value jsonb,
  PRIMARY KEY (org_id, project_id, type_key, field_id),
  FOREIGN KEY (org_id, project_id, type_key) REFERENCES project_type_configs (org_id, project_id, type_key),
  FOREIGN KEY (org_id, field_id) REFERENCES custom_field_defs (org_id, id)
);
CREATE INDEX field_bindings_by_field ON field_bindings (org_id, field_id, project_id, type_key);

CREATE TABLE issue_field_values (
  org_id uuid NOT NULL,
  issue_id uuid NOT NULL,
  field_id uuid NOT NULL,
  kind text NOT NULL,
  value jsonb NOT NULL,
  PRIMARY KEY (org_id, issue_id, field_id),
  FOREIGN KEY (org_id, issue_id) REFERENCES issues (org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, field_id, kind) REFERENCES custom_field_defs (org_id, id, kind) DEFERRABLE INITIALLY DEFERRED,
  CHECK (COALESCE(
    jsonb_typeof(value) = 'object' AND CASE kind
      WHEN 'short-text' THEN jsonb_typeof(value->'text') = 'string' AND value - 'text' = '{}'
      WHEN 'long-text' THEN jsonb_typeof(value->'text') = 'string' AND value - 'text' = '{}'
      WHEN 'url' THEN jsonb_typeof(value->'text') = 'string' AND value - 'text' = '{}'
      WHEN 'integer' THEN jsonb_typeof(value->'integer') = 'number' AND value - 'integer' = '{}'
      WHEN 'decimal' THEN jsonb_typeof(value->'decimal') = 'string' AND value - 'decimal' = '{}'
      WHEN 'boolean' THEN jsonb_typeof(value->'boolean') = 'boolean' AND value - 'boolean' = '{}'
      WHEN 'date' THEN jsonb_typeof(value->'date') = 'string' AND value - 'date' = '{}'
      WHEN 'datetime' THEN jsonb_typeof(value->'dateTime') = 'string' AND value - 'dateTime' = '{}'
      ELSE jsonb_typeof(value->'ids') = 'array' AND value - 'ids' = '{}'
    END, false))
);
CREATE INDEX issue_field_values_by_field ON issue_field_values (org_id, field_id, issue_id);

CREATE TABLE custom_field_options (
  org_id uuid NOT NULL,
  field_id uuid NOT NULL,
  option_id uuid NOT NULL,
  PRIMARY KEY (org_id, field_id, option_id),
  FOREIGN KEY (org_id, field_id) REFERENCES custom_field_defs (org_id, id)
);
CREATE TABLE issue_field_option_values (
  org_id uuid NOT NULL,
  issue_id uuid NOT NULL,
  field_id uuid NOT NULL,
  option_id uuid NOT NULL,
  PRIMARY KEY (org_id, issue_id, field_id, option_id),
  FOREIGN KEY (org_id, issue_id, field_id) REFERENCES issue_field_values (org_id, issue_id, field_id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, field_id, option_id) REFERENCES custom_field_options (org_id, field_id, option_id)
);
CREATE TABLE issue_field_user_values (
  org_id uuid NOT NULL,
  issue_id uuid NOT NULL,
  field_id uuid NOT NULL,
  user_id uuid NOT NULL,
  PRIMARY KEY (org_id, issue_id, field_id, user_id),
  FOREIGN KEY (org_id, issue_id, field_id) REFERENCES issue_field_values (org_id, issue_id, field_id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, user_id) REFERENCES org_memberships (org_id, user_id) ON DELETE CASCADE
);
CREATE INDEX issue_field_user_references ON issue_field_user_values (org_id, user_id);
-- +goose StatementBegin
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['org_issue_types','custom_field_defs','field_bindings','issue_field_values','custom_field_options','issue_field_option_values','issue_field_user_values'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I TO schoty_app
      USING (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)
      WITH CHECK (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;
-- +goose StatementEnd
GRANT SELECT, INSERT, UPDATE ON org_issue_types, custom_field_defs TO schoty_app;
GRANT UPDATE (active) ON project_type_configs TO schoty_app;
GRANT SELECT, INSERT, DELETE, UPDATE (default_value) ON field_bindings TO schoty_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON issue_field_values TO schoty_app;
GRANT SELECT, INSERT ON custom_field_options TO schoty_app;
GRANT SELECT, INSERT, DELETE ON issue_field_option_values, issue_field_user_values TO schoty_app;

-- +goose Down
DROP TABLE issue_field_user_values, issue_field_option_values, custom_field_options,
  issue_field_values, field_bindings, custom_field_defs;
DROP TRIGGER organization_issue_types ON organizations;
DROP FUNCTION seed_org_issue_types();
ALTER TABLE project_type_configs DROP CONSTRAINT project_type_configs_org_id_type_key_fkey,
  DROP COLUMN active,
  ADD FOREIGN KEY (type_key) REFERENCES issue_types (key);
DROP TABLE org_issue_types;

-- +goose Up
-- ADR 0122: custom field names are unique per workspace in any letter case (QA A07b-2), as milestone names are per
-- project (ADR 0106). Names that already differ only in case keep the oldest field's name; each later one gets " (2)",
-- " (3)", …, the first number no other field of the workspace has in any case, its name shortened to stay within 100
-- characters. A renamed field gets a new version, so open editors see the change. Row-level security is lifted as in
-- 00072.
ALTER TABLE custom_field_defs NO FORCE ROW LEVEL SECURITY;

-- +goose StatementBegin
DO $$
DECLARE
  r record;
  n int;
  candidate text;
BEGIN
  FOR r IN SELECT f.workspace_id, f.id, f.definition->>'name' AS name FROM custom_field_defs f
           WHERE EXISTS (SELECT 1 FROM custom_field_defs o
             WHERE o.workspace_id = f.workspace_id AND lower(o.definition->>'name') = lower(f.definition->>'name') AND o.id < f.id)
           ORDER BY f.workspace_id, f.id LOOP
    n := 2;
    LOOP
      candidate := left(r.name, 100 - length(' (' || n || ')')) || ' (' || n || ')';
      EXIT WHEN NOT EXISTS (SELECT 1 FROM custom_field_defs o
        WHERE o.workspace_id = r.workspace_id AND lower(o.definition->>'name') = lower(candidate));
      n := n + 1;
    END LOOP;
    UPDATE custom_field_defs SET definition = jsonb_set(definition, '{name}', to_jsonb(candidate)), version = version + 1
    WHERE workspace_id = r.workspace_id AND id = r.id;
  END LOOP;
END $$;
-- +goose StatementEnd

CREATE UNIQUE INDEX custom_field_defs_name_any_case ON custom_field_defs (workspace_id, lower(definition->>'name'));

ALTER TABLE custom_field_defs FORCE ROW LEVEL SECURITY;

-- +goose Down
-- Renamed fields keep their new names.
DROP INDEX custom_field_defs_name_any_case;

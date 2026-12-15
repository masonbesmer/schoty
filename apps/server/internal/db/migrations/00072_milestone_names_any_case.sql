-- +goose Up
-- ADR 0106 (amends ADR 0042): milestone names are unique per project in any letter case (QA A08-6). Names that already
-- differ only in case keep the oldest milestone's name; each later one gets " (2)", " (3)", …, the first number no other
-- milestone of the project has in any case, its name shortened to stay within 100 characters. A renamed milestone gets a
-- new version, so open editors see the change. Row-level security is lifted as in 00067.
ALTER TABLE milestones NO FORCE ROW LEVEL SECURITY;

-- +goose StatementBegin
DO $$
DECLARE
  r record;
  n int;
  candidate text;
BEGIN
  FOR r IN SELECT m.workspace_id, m.project_id, m.id, m.name FROM milestones m
           WHERE EXISTS (SELECT 1 FROM milestones o
             WHERE (o.workspace_id, o.project_id) = (m.workspace_id, m.project_id) AND lower(o.name) = lower(m.name)
               AND (o.created_at, o.id) < (m.created_at, m.id))
           ORDER BY m.workspace_id, m.project_id, m.created_at, m.id LOOP
    n := 2;
    LOOP
      candidate := left(r.name, 100 - length(' (' || n || ')')) || ' (' || n || ')';
      EXIT WHEN NOT EXISTS (SELECT 1 FROM milestones o
        WHERE (o.workspace_id, o.project_id) = (r.workspace_id, r.project_id) AND lower(o.name) = lower(candidate));
      n := n + 1;
    END LOOP;
    UPDATE milestones SET name = candidate, updated_at = now(), version = version + 1
    WHERE workspace_id = r.workspace_id AND id = r.id;
  END LOOP;
END $$;
-- +goose StatementEnd

ALTER TABLE milestones DROP CONSTRAINT milestones_workspace_id_project_id_name_key;
CREATE UNIQUE INDEX milestones_name_any_case ON milestones (workspace_id, project_id, lower(name));

ALTER TABLE milestones FORCE ROW LEVEL SECURITY;

-- +goose Down
-- The exact-name constraint returns; renamed milestones keep their new names.
DROP INDEX milestones_name_any_case;
ALTER TABLE milestones ADD CONSTRAINT milestones_workspace_id_project_id_name_key UNIQUE (workspace_id, project_id, name);

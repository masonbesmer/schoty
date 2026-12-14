-- +goose Up
-- ADR 0096 (amends ADR 0083): a project's default board also has a Canceled column, as Huly's board does. New
-- default boards get one column per todo, active, done and canceled status, and their filter takes the canceled
-- category too; a type bound to another workflow maps its canceled statuses again. Existing default boards whose
-- filter is still the one Schoty created get the canceled category in their filter and a column per canceled status
-- of their main type after their other columns; boards whose filter was edited, or that already map a canceled
-- status, stay as they are. Backlog stays off the board. Row-level security is lifted as in 00063.
ALTER TABLE projects NO FORCE ROW LEVEL SECURITY;
ALTER TABLE project_type_configs NO FORCE ROW LEVEL SECURITY;
ALTER TABLE workflow_versions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE saved_views NO FORCE ROW LEVEL SECURITY;
ALTER TABLE board_columns NO FORCE ROW LEVEL SECURITY;
ALTER TABLE column_status_mappings NO FORCE ROW LEVEL SECURITY;

-- +goose StatementBegin
CREATE OR REPLACE FUNCTION schoty_create_default_board(ws uuid, project uuid, owner uuid) RETURNS uuid
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  board uuid;
BEGIN
  INSERT INTO saved_views (workspace_id, name, owner_id, scope, project_id, project_default, query, display)
  VALUES (ws, 'Board', owner, 'project', project, true,
    jsonb_build_object('filter', jsonb_build_object('kind', 'and', 'children', jsonb_build_array(
      jsonb_build_object('kind', 'project', 'id', project),
      jsonb_build_object('kind', 'or', 'children', jsonb_build_array(
        jsonb_build_object('kind', 'status-category', 'value', 'todo'),
        jsonb_build_object('kind', 'status-category', 'value', 'active'),
        jsonb_build_object('kind', 'status-category', 'value', 'done'),
        jsonb_build_object('kind', 'status-category', 'value', 'canceled')))))),
    '{"layout": "board", "grouping": "none", "columns": []}')
  RETURNING id INTO board;

  WITH statuses AS (
    SELECT * FROM schoty_workflow_statuses(ws, project) WHERE category IN ('todo', 'active', 'done', 'canceled')
  ), main AS (
    SELECT s.*, uuidv7() AS column_id, (row_number() OVER (ORDER BY s.ord) - 1)::int AS position
    FROM statuses s WHERE s.type_key = (SELECT type_key FROM statuses ORDER BY type_key <> 'task', type_key LIMIT 1)
  ), columns AS (
    INSERT INTO board_columns (workspace_id, view_id, id, name, position)
    SELECT ws, board, column_id, left(name, 100), position FROM main WHERE position < 50
    RETURNING id
  )
  INSERT INTO column_status_mappings (workspace_id, view_id, column_id, project_id, type_key, status, is_default)
  SELECT ws, board, target.column_id, project, s.type_key, s.id, target.id = s.id
  FROM statuses s CROSS JOIN LATERAL (
    SELECT m.column_id, m.id FROM main m JOIN columns c ON c.id = m.column_id
    WHERE m.id = s.id OR m.category = s.category ORDER BY m.id = s.id DESC, m.position LIMIT 1
  ) target;
  RETURN board;
END;
$$;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE OR REPLACE FUNCTION schoty_map_default_board(ws uuid, project uuid, issue_type text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  DELETE FROM column_status_mappings m USING saved_views v
  WHERE (m.workspace_id, m.view_id, m.project_id, m.type_key) = (ws, v.id, project, issue_type)
    AND (v.workspace_id, v.project_id) = (ws, project) AND v.project_default AND v.deleted_at IS NULL;
  INSERT INTO column_status_mappings (workspace_id, view_id, column_id, project_id, type_key, status, is_default)
  SELECT ws, target.view_id, target.column_id, project, issue_type, s.id,
    row_number() OVER (PARTITION BY target.column_id ORDER BY s.ord) = 1
  FROM schoty_workflow_statuses(ws, project) s CROSS JOIN LATERAL (
    SELECT m.view_id, m.column_id FROM saved_views v
    JOIN column_status_mappings m ON (m.workspace_id, m.view_id, m.project_id) = (ws, v.id, project)
    JOIN board_columns c ON (c.workspace_id, c.view_id, c.id) = (ws, v.id, m.column_id)
    WHERE (v.workspace_id, v.project_id) = (ws, project) AND v.project_default AND v.deleted_at IS NULL
      AND (m.status = s.id OR schoty_status_category(ws, project, m.type_key, m.status) = s.category)
    ORDER BY m.status = s.id DESC, c.position LIMIT 1
  ) target
  WHERE s.type_key = issue_type AND s.category IN ('todo', 'active', 'done', 'canceled');
END;
$$;
-- +goose StatementEnd

-- +goose StatementBegin
DO $$
DECLARE
  b record;
  main_type text;
  next_position int;
BEGIN
  FOR b IN SELECT v.workspace_id AS ws, v.id, v.project_id AS project FROM saved_views v
    WHERE v.project_default AND v.deleted_at IS NULL
      AND v.query->'filter' = jsonb_build_object('kind', 'and', 'children', jsonb_build_array(
        jsonb_build_object('kind', 'project', 'id', v.project_id),
        jsonb_build_object('kind', 'or', 'children', jsonb_build_array(
          jsonb_build_object('kind', 'status-category', 'value', 'todo'),
          jsonb_build_object('kind', 'status-category', 'value', 'active'),
          jsonb_build_object('kind', 'status-category', 'value', 'done')))))
      AND NOT EXISTS (SELECT FROM column_status_mappings m WHERE (m.workspace_id, m.view_id) = (v.workspace_id, v.id)
        AND schoty_status_category(m.workspace_id, m.project_id, m.type_key, m.status) = 'canceled')
  LOOP
    UPDATE saved_views SET version = version + 1,
      query = jsonb_set(query, '{filter,children,1,children}',
        query->'filter'->'children'->1->'children' || jsonb_build_array(jsonb_build_object('kind', 'status-category', 'value', 'canceled')))
    WHERE (workspace_id, id) = (b.ws, b.id);

    SELECT type_key INTO main_type FROM schoty_workflow_statuses(b.ws, b.project)
    WHERE category IN ('todo', 'active', 'done', 'canceled') ORDER BY type_key <> 'task', type_key LIMIT 1;
    SELECT COALESCE(max(position) + 1, 0) INTO next_position FROM board_columns WHERE (workspace_id, view_id) = (b.ws, b.id);
    CONTINUE WHEN main_type IS NULL;

    WITH statuses AS (
      SELECT * FROM schoty_workflow_statuses(b.ws, b.project) WHERE category = 'canceled'
    ), main AS (
      SELECT s.*, uuidv7() AS column_id, next_position + (row_number() OVER (ORDER BY s.ord) - 1)::int AS position
      FROM statuses s WHERE s.type_key = main_type
    ), columns AS (
      INSERT INTO board_columns (workspace_id, view_id, id, name, position)
      SELECT b.ws, b.id, column_id, left(name, 100), position FROM main WHERE position < 50
      RETURNING id
    )
    INSERT INTO column_status_mappings (workspace_id, view_id, column_id, project_id, type_key, status, is_default)
    SELECT b.ws, b.id, target.column_id, b.project, s.type_key, s.id, target.id = s.id
    FROM statuses s CROSS JOIN LATERAL (
      SELECT m.column_id, m.id FROM main m JOIN columns c ON c.id = m.column_id
      WHERE m.id = s.id OR m.category = s.category ORDER BY m.id = s.id DESC, m.position LIMIT 1
    ) target;
  END LOOP;
END;
$$;
-- +goose StatementEnd

ALTER TABLE projects FORCE ROW LEVEL SECURITY;
ALTER TABLE project_type_configs FORCE ROW LEVEL SECURITY;
ALTER TABLE workflow_versions FORCE ROW LEVEL SECURITY;
ALTER TABLE saved_views FORCE ROW LEVEL SECURITY;
ALTER TABLE board_columns FORCE ROW LEVEL SECURITY;
ALTER TABLE column_status_mappings FORCE ROW LEVEL SECURITY;

-- +goose Down
-- New default boards go back to todo, active and done columns. Boards this migration gave a Canceled column keep it
-- (removing a column people may have used would drop its cards' place); their filter keeps the canceled category.
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION schoty_create_default_board(ws uuid, project uuid, owner uuid) RETURNS uuid
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  board uuid;
BEGIN
  INSERT INTO saved_views (workspace_id, name, owner_id, scope, project_id, project_default, query, display)
  VALUES (ws, 'Board', owner, 'project', project, true,
    jsonb_build_object('filter', jsonb_build_object('kind', 'and', 'children', jsonb_build_array(
      jsonb_build_object('kind', 'project', 'id', project),
      jsonb_build_object('kind', 'or', 'children', jsonb_build_array(
        jsonb_build_object('kind', 'status-category', 'value', 'todo'),
        jsonb_build_object('kind', 'status-category', 'value', 'active'),
        jsonb_build_object('kind', 'status-category', 'value', 'done')))))),
    '{"layout": "board", "grouping": "none", "columns": []}')
  RETURNING id INTO board;

  WITH statuses AS (
    SELECT * FROM schoty_workflow_statuses(ws, project) WHERE category IN ('todo', 'active', 'done')
  ), main AS (
    SELECT s.*, uuidv7() AS column_id, (row_number() OVER (ORDER BY s.ord) - 1)::int AS position
    FROM statuses s WHERE s.type_key = (SELECT type_key FROM statuses ORDER BY type_key <> 'task', type_key LIMIT 1)
  ), columns AS (
    INSERT INTO board_columns (workspace_id, view_id, id, name, position)
    SELECT ws, board, column_id, left(name, 100), position FROM main WHERE position < 50
    RETURNING id
  )
  INSERT INTO column_status_mappings (workspace_id, view_id, column_id, project_id, type_key, status, is_default)
  SELECT ws, board, target.column_id, project, s.type_key, s.id, target.id = s.id
  FROM statuses s CROSS JOIN LATERAL (
    SELECT m.column_id, m.id FROM main m JOIN columns c ON c.id = m.column_id
    WHERE m.id = s.id OR m.category = s.category ORDER BY m.id = s.id DESC, m.position LIMIT 1
  ) target;
  RETURN board;
END;
$$;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE OR REPLACE FUNCTION schoty_map_default_board(ws uuid, project uuid, issue_type text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  DELETE FROM column_status_mappings m USING saved_views v
  WHERE (m.workspace_id, m.view_id, m.project_id, m.type_key) = (ws, v.id, project, issue_type)
    AND (v.workspace_id, v.project_id) = (ws, project) AND v.project_default AND v.deleted_at IS NULL;
  INSERT INTO column_status_mappings (workspace_id, view_id, column_id, project_id, type_key, status, is_default)
  SELECT ws, target.view_id, target.column_id, project, issue_type, s.id,
    row_number() OVER (PARTITION BY target.column_id ORDER BY s.ord) = 1
  FROM schoty_workflow_statuses(ws, project) s CROSS JOIN LATERAL (
    SELECT m.view_id, m.column_id FROM saved_views v
    JOIN column_status_mappings m ON (m.workspace_id, m.view_id, m.project_id) = (ws, v.id, project)
    JOIN board_columns c ON (c.workspace_id, c.view_id, c.id) = (ws, v.id, m.column_id)
    WHERE (v.workspace_id, v.project_id) = (ws, project) AND v.project_default AND v.deleted_at IS NULL
      AND (m.status = s.id OR schoty_status_category(ws, project, m.type_key, m.status) = s.category)
    ORDER BY m.status = s.id DESC, c.position LIMIT 1
  ) target
  WHERE s.type_key = issue_type AND s.category IN ('todo', 'active', 'done');
END;
$$;
-- +goose StatementEnd

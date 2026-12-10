-- +goose Up
-- V20-4 (ADR 0083): every project has a default board, a project-scoped saved view with one
-- column per todo, active and done status. The owner may lack BYPASSRLS, so row-level
-- security is lifted on the tables read and written here for this transaction (as 00062).
ALTER TABLE workspace_memberships NO FORCE ROW LEVEL SECURITY;
ALTER TABLE projects NO FORCE ROW LEVEL SECURITY;
ALTER TABLE project_type_configs NO FORCE ROW LEVEL SECURITY;
ALTER TABLE workflow_versions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE saved_views NO FORCE ROW LEVEL SECURITY;
ALTER TABLE board_columns NO FORCE ROW LEVEL SECURITY;
ALTER TABLE column_status_mappings NO FORCE ROW LEVEL SECURITY;

ALTER TABLE saved_views ADD COLUMN project_default boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT saved_views_project_default CHECK (NOT project_default OR scope = 'project');
CREATE UNIQUE INDEX saved_views_one_project_default ON saved_views (workspace_id, project_id) WHERE project_default AND deleted_at IS NULL;

-- The category of an issue's status in the workflow bound to its project and type. Without
-- a bound workflow the built-in one applies (internal/workflow.Default), whose status ids
-- are its categories. NULL when the status is not in the workflow.
-- +goose StatementBegin
CREATE FUNCTION schoty_status_category(uuid, uuid, text, text) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT CASE WHEN t.workflow_id IS NULL THEN
      CASE WHEN $4 IN ('backlog', 'todo', 'active', 'done', 'canceled') THEN $4 END
    ELSE (SELECT s->>'category' FROM workflow_versions v CROSS JOIN jsonb_array_elements(v.definition->'statuses') s
      WHERE (v.workspace_id, v.workflow_id, v.version) = (t.workspace_id, t.workflow_id, t.workflow_version) AND s->>'id' = $4) END
  FROM project_type_configs t WHERE (t.workspace_id, t.project_id, t.type_key) = ($1, $2, $3);
$$;
-- +goose StatementEnd

-- The statuses of the workflow bound to an active type of a project, in workflow order.
-- +goose StatementBegin
CREATE FUNCTION schoty_workflow_statuses(ws uuid, project uuid)
RETURNS TABLE (type_key text, ord bigint, id text, name text, category text)
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT t.type_key, s.ord, s.value->>'id', s.value->>'name', s.value->>'category'
  FROM project_type_configs t
  LEFT JOIN workflow_versions v ON (v.workspace_id, v.workflow_id, v.version) = (t.workspace_id, t.workflow_id, t.workflow_version)
  CROSS JOIN LATERAL jsonb_array_elements(COALESCE(v.definition->'statuses', '[
    {"id": "backlog", "name": "Backlog", "category": "backlog"}, {"id": "todo", "name": "To do", "category": "todo"},
    {"id": "active", "name": "In progress", "category": "active"}, {"id": "done", "name": "Done", "category": "done"},
    {"id": "canceled", "name": "Canceled", "category": "canceled"}]'::jsonb)) WITH ORDINALITY AS s(value, ord)
  WHERE (t.workspace_id, t.project_id) = (ws, project) AND t.active;
$$;
-- +goose StatementEnd

-- Creates a project's default board, owned by owner. Its columns are the todo, active and
-- done statuses of the workflow of the project's Task type (else its first active type), in
-- workflow order. Every active type's statuses in those categories map to the column of the
-- same status, else to the first column of the same category. Backlog and canceled
-- statuses get no column, and the filter leaves them out, so a backlog issue is never on it.
-- +goose StatementBegin
CREATE FUNCTION schoty_create_default_board(ws uuid, project uuid, owner uuid) RETURNS uuid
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

-- Maps a type's statuses on the project's default board again after its workflow changed:
-- each todo, active and done status goes to the first column that maps the same status for
-- another type, else a status of the same category. Without such a column it stays unmapped.
-- +goose StatementBegin
CREATE FUNCTION schoty_map_default_board(ws uuid, project uuid, issue_type text) RETURNS void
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

-- A project that already has a board shared with it keeps its oldest one as the default.
UPDATE saved_views SET project_default = true WHERE id IN (
  SELECT DISTINCT ON (project_id) id FROM saved_views
  WHERE scope = 'project' AND deleted_at IS NULL AND owner_id IS NOT NULL AND COALESCE(display->>'layout', 'board') = 'board'
  ORDER BY project_id, id);
-- Every other project gets a new one, owned by an active owner of its workspace if it has one.
SELECT schoty_create_default_board(p.workspace_id, p.id, owner.user_id)
FROM projects p CROSS JOIN LATERAL (
  SELECT m.user_id FROM workspace_memberships m JOIN users u ON u.id = m.user_id
  WHERE m.workspace_id = p.workspace_id
  ORDER BY u.status = 'active' DESC, m.role = 'owner' DESC, m.role = 'admin' DESC, m.created_at, m.user_id LIMIT 1
) owner
WHERE NOT EXISTS (SELECT FROM saved_views v WHERE v.project_id = p.id AND v.project_default AND v.deleted_at IS NULL);

ALTER TABLE workspace_memberships FORCE ROW LEVEL SECURITY;
ALTER TABLE projects FORCE ROW LEVEL SECURITY;
ALTER TABLE project_type_configs FORCE ROW LEVEL SECURITY;
ALTER TABLE workflow_versions FORCE ROW LEVEL SECURITY;
ALTER TABLE saved_views FORCE ROW LEVEL SECURITY;
ALTER TABLE board_columns FORCE ROW LEVEL SECURITY;
ALTER TABLE column_status_mappings FORCE ROW LEVEL SECURITY;

-- +goose Down
-- Views whose filter uses the 2.0 status-category or epic filters (every board this
-- migration or a 2.0 server created) go to the trash, which 1.x filters cannot read.
-- Boards that already existed stay as they were.
ALTER TABLE saved_views NO FORCE ROW LEVEL SECURITY;
UPDATE saved_views SET deleted_at = statement_timestamp(), version = version + 1
WHERE deleted_at IS NULL AND jsonb_path_exists(query, '$.** ? (@.kind == "status-category" || @.kind == "epic")');
ALTER TABLE saved_views FORCE ROW LEVEL SECURITY;
DROP FUNCTION schoty_map_default_board(uuid, uuid, text);
DROP FUNCTION schoty_create_default_board(uuid, uuid, uuid);
DROP FUNCTION schoty_workflow_statuses(uuid, uuid);
DROP FUNCTION schoty_status_category(uuid, uuid, text, text);
DROP INDEX saved_views_one_project_default;
ALTER TABLE saved_views DROP CONSTRAINT saved_views_project_default, DROP COLUMN project_default;

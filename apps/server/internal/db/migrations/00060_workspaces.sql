-- +goose Up
-- Organizations become workspaces (ADR 0083): tables, columns, constraint and index names,
-- the row-level security setting, functions, stored enum values, audit and event types, and
-- queued job arguments. Renames rewrite no table; each takes a short exclusive lock.
ALTER TABLE organizations RENAME TO workspaces;
ALTER TABLE org_memberships RENAME TO workspace_memberships;
ALTER TABLE org_invites RENAME TO workspace_invites;
ALTER TABLE org_issue_types RENAME TO workspace_issue_types;
ALTER TRIGGER organization_issue_types ON workspaces RENAME TO workspace_issue_types;
ALTER FUNCTION seed_org_issue_types() RENAME TO seed_workspace_issue_types;

ALTER TABLE agent_approvals RENAME COLUMN org_id TO workspace_id;
ALTER TABLE agent_profiles RENAME COLUMN org_id TO workspace_id;
ALTER TABLE agent_run_events RENAME COLUMN org_id TO workspace_id;
ALTER TABLE agent_run_live_activities RENAME COLUMN org_id TO workspace_id;
ALTER TABLE agent_run_stages RENAME COLUMN org_id TO workspace_id;
ALTER TABLE agent_run_usage RENAME COLUMN org_id TO workspace_id;
ALTER TABLE agent_runs RENAME COLUMN org_id TO workspace_id;
ALTER TABLE ai_budgets RENAME COLUMN org_id TO workspace_id;
ALTER TABLE ai_reservations RENAME COLUMN org_id TO workspace_id;
ALTER TABLE api_tokens RENAME COLUMN org_id TO workspace_id;
ALTER TABLE audit_events RENAME COLUMN org_id TO workspace_id;
ALTER TABLE automation_rule_versions RENAME COLUMN org_id TO workspace_id;
ALTER TABLE automation_rules RENAME COLUMN org_id TO workspace_id;
ALTER TABLE automation_runs RENAME COLUMN org_id TO workspace_id;
ALTER TABLE automation_steps RENAME COLUMN org_id TO workspace_id;
ALTER TABLE board_columns RENAME COLUMN org_id TO workspace_id;
ALTER TABLE board_ranks RENAME COLUMN org_id TO workspace_id;
ALTER TABLE bulk_edit_receipts RENAME COLUMN org_id TO workspace_id;
ALTER TABLE collaboration_receipts RENAME COLUMN org_id TO workspace_id;
ALTER TABLE column_status_mappings RENAME COLUMN org_id TO workspace_id;
ALTER TABLE comment_revisions RENAME COLUMN org_id TO workspace_id;
ALTER TABLE csv_imports RENAME COLUMN org_id TO workspace_id;
ALTER TABLE custom_field_defs RENAME COLUMN org_id TO workspace_id;
ALTER TABLE custom_field_options RENAME COLUMN org_id TO workspace_id;
ALTER TABLE dashboards RENAME COLUMN org_id TO workspace_id;
ALTER TABLE document_mentions RENAME COLUMN org_id TO workspace_id;
ALTER TABLE field_bindings RENAME COLUMN org_id TO workspace_id;
ALTER TABLE git_checks RENAME COLUMN org_id TO workspace_id;
ALTER TABLE git_connections RENAME COLUMN org_id TO workspace_id;
ALTER TABLE git_deliveries RENAME COLUMN org_id TO workspace_id;
ALTER TABLE git_links RENAME COLUMN org_id TO workspace_id;
ALTER TABLE git_repositories RENAME COLUMN org_id TO workspace_id;
ALTER TABLE issue_activity RENAME COLUMN org_id TO workspace_id;
ALTER TABLE issue_aliases RENAME COLUMN org_id TO workspace_id;
ALTER TABLE issue_approvals RENAME COLUMN org_id TO workspace_id;
ALTER TABLE issue_assignees RENAME COLUMN org_id TO workspace_id;
ALTER TABLE issue_attachments RENAME COLUMN org_id TO workspace_id;
ALTER TABLE issue_comments RENAME COLUMN org_id TO workspace_id;
ALTER TABLE issue_field_option_values RENAME COLUMN org_id TO workspace_id;
ALTER TABLE issue_field_user_values RENAME COLUMN org_id TO workspace_id;
ALTER TABLE issue_field_values RENAME COLUMN org_id TO workspace_id;
ALTER TABLE issue_labels RENAME COLUMN org_id TO workspace_id;
ALTER TABLE issue_mutation_receipts RENAME COLUMN org_id TO workspace_id;
ALTER TABLE issue_references RENAME COLUMN org_id TO workspace_id;
ALTER TABLE issue_relations RENAME COLUMN org_id TO workspace_id;
ALTER TABLE issue_templates RENAME COLUMN org_id TO workspace_id;
ALTER TABLE issue_watchers RENAME COLUMN org_id TO workspace_id;
ALTER TABLE issues RENAME COLUMN org_id TO workspace_id;
ALTER TABLE labels RENAME COLUMN org_id TO workspace_id;
ALTER TABLE milestones RENAME COLUMN org_id TO workspace_id;
ALTER TABLE model_invocations RENAME COLUMN org_id TO workspace_id;
ALTER TABLE model_providers RENAME COLUMN org_id TO workspace_id;
ALTER TABLE notification_preferences RENAME COLUMN org_id TO workspace_id;
ALTER TABLE notification_rules RENAME COLUMN org_id TO workspace_id;
ALTER TABLE notifications RENAME COLUMN org_id TO workspace_id;
ALTER TABLE outbox_dispatches RENAME COLUMN org_id TO workspace_id;
ALTER TABLE outbox_events RENAME COLUMN org_id TO workspace_id;
ALTER TABLE pipeline_versions RENAME COLUMN org_id TO workspace_id;
ALTER TABLE pipelines RENAME COLUMN org_id TO workspace_id;
ALTER TABLE plugin_deliveries RENAME COLUMN org_id TO workspace_id;
ALTER TABLE plugin_installs RENAME COLUMN org_id TO workspace_id;
ALTER TABLE project_counters RENAME COLUMN org_id TO workspace_id;
ALTER TABLE project_grants RENAME COLUMN org_id TO workspace_id;
ALTER TABLE project_repositories RENAME COLUMN org_id TO workspace_id;
ALTER TABLE project_type_configs RENAME COLUMN org_id TO workspace_id;
ALTER TABLE projects RENAME COLUMN org_id TO workspace_id;
ALTER TABLE publications RENAME COLUMN org_id TO workspace_id;
ALTER TABLE recurrence_occurrences RENAME COLUMN org_id TO workspace_id;
ALTER TABLE recurrence_rules RENAME COLUMN org_id TO workspace_id;
ALTER TABLE reschedule_plans RENAME COLUMN org_id TO workspace_id;
ALTER TABLE saved_views RENAME COLUMN org_id TO workspace_id;
ALTER TABLE service_identities RENAME COLUMN org_id TO workspace_id;
ALTER TABLE team_memberships RENAME COLUMN org_id TO workspace_id;
ALTER TABLE teams RENAME COLUMN org_id TO workspace_id;
ALTER TABLE view_creation_receipts RENAME COLUMN org_id TO workspace_id;
ALTER TABLE workflow_mutation_receipts RENAME COLUMN org_id TO workspace_id;
ALTER TABLE workflow_versions RENAME COLUMN org_id TO workspace_id;
ALTER TABLE workflows RENAME COLUMN org_id TO workspace_id;
ALTER TABLE workspace_invites RENAME COLUMN org_id TO workspace_id;
ALTER TABLE workspace_issue_types RENAME COLUMN org_id TO workspace_id;
ALTER TABLE workspace_memberships RENAME COLUMN org_id TO workspace_id;

-- A renamed constraint or index name longer than PostgreSQL's 63 bytes is cut in the middle,
-- keeping its kind suffix (_key, _fkey), so two long names cannot collapse into one.
-- +goose StatementBegin
CREATE FUNCTION pg_temp.workspace_name(old text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN length(n) <= 63 THEN n
    ELSE left(n, 62 - length(substring(n FROM '[^_]+$'))) || '_' || substring(n FROM '[^_]+$') END
  FROM (SELECT regexp_replace(regexp_replace(old, 'organizations', 'workspaces', 'g'), '(^|_)org(_|$)', '\1workspace\2', 'g') AS n) r
$$;
-- +goose StatementEnd

-- +goose StatementBegin
DO $$
DECLARE
  r record;
BEGIN
  -- Constraints first (renaming a unique or primary key renames its index), then the rest.
  FOR r IN SELECT c.conrelid::regclass AS tbl, c.conname FROM pg_constraint c
           WHERE c.connamespace = 'public'::regnamespace AND c.conname ~ '(^|_)(org|organizations?)(_|$)' LOOP
    EXECUTE format('ALTER TABLE %s RENAME CONSTRAINT %I TO %I', r.tbl, r.conname,
      pg_temp.workspace_name(r.conname));
  END LOOP;
  FOR r IN SELECT c.relname FROM pg_class c
           WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'i' AND c.relname ~ '(^|_)(org|organizations?)(_|$)' LOOP
    EXECUTE format('ALTER INDEX %I RENAME TO %I', r.relname,
      pg_temp.workspace_name(r.relname));
  END LOOP;
  -- Policies read the tenant from a setting; column and table references follow the renames.
  FOR r IN SELECT p.polname, p.polrelid::regclass AS tbl,
                  pg_get_expr(p.polqual, p.polrelid) AS qual, pg_get_expr(p.polwithcheck, p.polrelid) AS chk
           FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
           WHERE c.relnamespace = 'public'::regnamespace LOOP
    IF r.qual LIKE '%schoty.org_id%' THEN
      EXECUTE format('ALTER POLICY %I ON %s USING (%s)', r.polname, r.tbl, replace(r.qual, 'schoty.org_id', 'schoty.workspace_id'));
    END IF;
    IF r.chk LIKE '%schoty.org_id%' THEN
      EXECUTE format('ALTER POLICY %I ON %s WITH CHECK (%s)', r.polname, r.tbl, replace(r.chk, 'schoty.org_id', 'schoty.workspace_id'));
    END IF;
  END LOOP;
END $$;
-- +goose StatementEnd
DROP FUNCTION pg_temp.workspace_name(text);

ALTER TABLE projects DROP CONSTRAINT projects_visibility_check;
UPDATE projects SET visibility = 'workspace' WHERE visibility = 'organization';
ALTER TABLE projects ADD CONSTRAINT projects_visibility_check CHECK (visibility IN ('private', 'workspace'));
ALTER TABLE saved_views DROP CONSTRAINT saved_views_scope_check;
UPDATE saved_views SET scope = 'workspace' WHERE scope = 'organization';
ALTER TABLE saved_views ADD CONSTRAINT saved_views_scope_check CHECK (scope IN ('personal', 'team', 'project', 'workspace'));
ALTER TABLE dashboards DROP CONSTRAINT dashboards_scope_check;
UPDATE dashboards SET scope = 'workspace' WHERE scope = 'organization';
ALTER TABLE dashboards ADD CONSTRAINT dashboards_scope_check CHECK (scope IN ('personal', 'project', 'workspace'));
ALTER TABLE ai_budgets DROP CONSTRAINT ai_budgets_scope_check, DROP CONSTRAINT ai_budgets_check1;
UPDATE ai_budgets SET scope = 'workspace' WHERE scope = 'org';
ALTER TABLE ai_budgets ADD CONSTRAINT ai_budgets_scope_check CHECK (scope IN ('workspace', 'project', 'user', 'agent')),
  ADD CONSTRAINT ai_budgets_check1 CHECK ((scope = 'workspace') = (scope_id IS NULL));

UPDATE audit_events SET action = 'workspace.' || substr(action, length('organization.') + 1) WHERE action LIKE 'organization.%';
UPDATE audit_events SET target_type = 'workspace' WHERE target_type = 'organization';
UPDATE outbox_events SET type = 'workspace.' || substr(type, length('organization.') + 1) WHERE type LIKE 'organization.%';
UPDATE outbox_events SET resource_type = 'workspace' WHERE resource_type = 'organization';

-- Plugins built for API version 1 call /api/v1 and use {org} links: disable them and their
-- service identities. They are installed again with an apiVersion 2 manifest.
UPDATE users u SET status = 'disabled', updated_at = now() FROM plugin_installs p
WHERE u.id = p.user_id AND p.uninstalled_at IS NULL AND p.enabled AND p.manifest->>'apiVersion' = '1';
UPDATE plugin_installs SET enabled = false, version = version + 1, updated_at = now()
WHERE uninstalled_at IS NULL AND enabled AND manifest->>'apiVersion' = '1';

-- Queued jobs carry the tenant under the old JSON keys.
-- +goose StatementBegin
DO $$
BEGIN
  IF to_regclass('river_job') IS NOT NULL THEN
    UPDATE river_job SET args = (args - 'org') || jsonb_build_object('workspace', args->'org') WHERE args ? 'org';
    UPDATE river_job SET args = (args - 'org_id') || jsonb_build_object('workspace_id', args->'org_id') WHERE args ? 'org_id';
  END IF;
END $$;
-- +goose StatementEnd

DROP FUNCTION api_token_principal(bytea);
DROP FUNCTION attachment_usage_by_org();
DROP FUNCTION due_automation_rules(timestamp with time zone, integer);
DROP FUNCTION due_git_repositories(integer);
DROP FUNCTION due_recurrence_rules(timestamp with time zone, integer);
DROP FUNCTION expired_agent_approvals(integer);
DROP FUNCTION expired_agent_leases(integer);
DROP FUNCTION pending_notification_emails(integer);
DROP FUNCTION public_publication(bytea, text);
DROP FUNCTION purge_organization(uuid);
DROP FUNCTION purge_project(uuid, uuid);
DROP FUNCTION schoty_index_issue_references(uuid);
DROP FUNCTION schoty_issue_matches_custom(uuid, uuid, uuid, text, uuid, text, jsonb);
DROP FUNCTION stale_ai_reservations(interval, integer);
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION api_token_principal(hash bytea)
 RETURNS TABLE(id uuid, workspace_id uuid, user_id uuid, scopes text[], last_used_at timestamp with time zone, run_id uuid, run_project uuid, run_tools text[], plan_hash bytea)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET row_security TO 'off'
AS $function$
  SELECT t.id, t.workspace_id, t.user_id, t.scopes, t.last_used_at, t.run_id, r.project_id, t.run_tools, t.plan_hash
  FROM api_tokens t JOIN users u ON u.id = t.user_id
  LEFT JOIN agent_runs r ON r.workspace_id = t.workspace_id AND r.id = t.run_id
  WHERE t.token_hash = hash AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at > now()) AND u.status = 'active'
    AND (t.run_id IS NULL OR r.fence = t.run_fence AND r.state IN ('leased', 'running', 'waiting_approval') AND r.lease_expires_at > now())
    AND NOT EXISTS (SELECT FROM workspaces o WHERE o.id = t.workspace_id AND o.deleted_at IS NOT NULL)
$function$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION api_token_principal(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION api_token_principal(bytea) TO schoty_app;
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION attachment_usage_by_workspace()
 RETURNS TABLE(workspace_id uuid, bytes bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET row_security TO 'off'
AS $function$
  SELECT o.id, COALESCE(sum(a.byte_size), 0)::bigint
  FROM workspaces o LEFT JOIN issue_attachments a ON a.workspace_id = o.id AND a.state <> 'deleted'
  GROUP BY o.id
$function$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION attachment_usage_by_workspace() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION attachment_usage_by_workspace() TO schoty_app;
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION due_automation_rules(at timestamp with time zone, max_rows integer)
 RETURNS TABLE(workspace_id uuid, id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET row_security TO 'off'
AS $function$
  SELECT r.workspace_id, r.id FROM automation_rules r
  WHERE r.enabled AND r.next_run_at <= at
    AND NOT EXISTS (SELECT FROM workspaces o WHERE o.id = r.workspace_id AND o.deleted_at IS NOT NULL)
    AND NOT EXISTS (SELECT FROM projects pr WHERE (pr.workspace_id, pr.id) = (r.workspace_id, r.project_id) AND pr.deleted_at IS NOT NULL)
  ORDER BY r.next_run_at LIMIT max_rows
$function$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION due_automation_rules(timestamp with time zone, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION due_automation_rules(timestamp with time zone, integer) TO schoty_app;
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION due_git_repositories(max_rows integer)
 RETURNS TABLE(workspace_id uuid, id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET row_security TO 'off'
AS $function$
  SELECT r.workspace_id, r.id FROM git_repositories r
  JOIN git_connections c ON (c.workspace_id, c.id) = (r.workspace_id, r.connection_id)
  WHERE NOT c.paused AND r.next_poll_at <= now() AND (r.rate_limited_until IS NULL OR r.rate_limited_until <= now())
    AND NOT EXISTS (SELECT FROM workspaces o WHERE o.id = r.workspace_id AND o.deleted_at IS NOT NULL)
  ORDER BY r.next_poll_at LIMIT max_rows
$function$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION due_git_repositories(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION due_git_repositories(integer) TO schoty_app;
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION due_recurrence_rules(at timestamp with time zone, max_rows integer)
 RETURNS TABLE(workspace_id uuid, id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET row_security TO 'off'
AS $function$
  SELECT r.workspace_id, r.id FROM recurrence_rules r
  WHERE r.state = 'active' AND r.next_at <= at
    AND NOT EXISTS (SELECT FROM workspaces o WHERE o.id = r.workspace_id AND o.deleted_at IS NOT NULL)
    AND NOT EXISTS (SELECT FROM projects pr WHERE (pr.workspace_id, pr.id) = (r.workspace_id, r.project_id) AND pr.deleted_at IS NOT NULL)
  ORDER BY r.next_at LIMIT max_rows
$function$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION due_recurrence_rules(timestamp with time zone, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION due_recurrence_rules(timestamp with time zone, integer) TO schoty_app;
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION expired_agent_approvals(max_rows integer)
 RETURNS TABLE(workspace_id uuid, id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET row_security TO 'off'
AS $function$
  SELECT a.workspace_id, a.id FROM agent_approvals a WHERE a.state = 'pending' AND a.expires_at < now()
    AND NOT EXISTS (SELECT FROM workspaces o WHERE o.id = a.workspace_id AND o.deleted_at IS NOT NULL)
  ORDER BY a.expires_at LIMIT max_rows
$function$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION expired_agent_approvals(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION expired_agent_approvals(integer) TO schoty_app;
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION expired_agent_leases(max_rows integer)
 RETURNS TABLE(workspace_id uuid, id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET row_security TO 'off'
AS $function$
  SELECT r.workspace_id, r.id FROM agent_runs r
  WHERE r.state IN ('leased', 'running', 'waiting_approval', 'cancel_requested') AND r.lease_expires_at < now()
    AND NOT EXISTS (SELECT FROM workspaces o WHERE o.id = r.workspace_id AND o.deleted_at IS NOT NULL)
  ORDER BY r.lease_expires_at LIMIT max_rows
$function$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION expired_agent_leases(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION expired_agent_leases(integer) TO schoty_app;
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION outbox_event_project()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW.resource_type = 'issue' THEN
    SELECT i.project_id INTO NEW.project_id FROM issues i WHERE i.workspace_id = NEW.workspace_id AND i.id = NEW.resource_id;
  END IF;
  RETURN NEW;
END $function$;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION pending_notification_emails(max_rows integer)
 RETURNS TABLE(workspace_id uuid, id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET row_security TO 'off'
AS $function$
  SELECT n.workspace_id, n.id FROM notifications n WHERE n.email_state = 'pending'
    AND NOT EXISTS (SELECT FROM workspaces o WHERE o.id = n.workspace_id AND o.deleted_at IS NOT NULL)
  ORDER BY n.id LIMIT max_rows
$function$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION pending_notification_emails(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pending_notification_emails(integer) TO schoty_app;
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION public_publication(hash bytea, public_slug text)
 RETURNS TABLE(workspace_id uuid, id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET row_security TO 'off'
AS $function$
  SELECT p.workspace_id, p.id FROM publications p
  WHERE p.active AND p.deleted_at IS NULL AND (p.token_hash = hash OR p.slug = public_slug)
    AND NOT EXISTS (SELECT FROM workspaces o WHERE o.id = p.workspace_id AND o.deleted_at IS NOT NULL)
    AND NOT EXISTS (SELECT FROM projects pr WHERE (pr.workspace_id, pr.id) = (p.workspace_id, p.project_id) AND pr.deleted_at IS NOT NULL)
$function$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION public_publication(bytea, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public_publication(bytea, text) TO schoty_app;
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION purge_workspace(target uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET row_security TO 'off'
AS $function$
DECLARE
  t regclass;
BEGIN
  PERFORM FROM workspaces WHERE id = target AND deleted_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'workspace is not deleted' USING ERRCODE = 'no_data_found';
  END IF;
  FOREACH t IN ARRAY purge_table_order() LOOP
    EXECUTE format('DELETE FROM %s WHERE workspace_id = $1', t) USING target;
  END LOOP;
  DELETE FROM workspaces WHERE id = target;
END $function$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION purge_workspace(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION purge_workspace(uuid) TO schoty_app;
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION purge_project(target_workspace uuid, target uuid)
 RETURNS SETOF uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET row_security TO 'off'
AS $function$
DECLARE
  tables regclass[] := purge_table_order();
  t regclass;
  k record;
  doomed regclass[] := '{}';
  conds text[];
  n bigint;
BEGIN
  UPDATE projects SET purged_at = statement_timestamp(), name = key, version = version + 1
  WHERE workspace_id = target_workspace AND id = target AND deleted_at IS NOT NULL AND purged_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'project is not deleted' USING ERRCODE = 'no_data_found';
  END IF;
  -- References without a foreign key: the project's budgets go; its AI spend stays in the
  -- workspace's, user's and agent's budgets, no longer attributed to the project.
  DELETE FROM ai_budgets WHERE workspace_id = target_workspace AND scope = 'project' AND scope_id = target;
  UPDATE ai_reservations SET project_id = NULL WHERE workspace_id = target_workspace AND project_id = target;
  -- Collect, parents first, each table's doomed rows into pg_temp.purge_<oid>.
  FOR i IN REVERSE cardinality(tables)..1 LOOP
    t := tables[i];
    conds := '{}';
    IF t = 'projects'::regclass THEN
      conds := conds || 'id = $2'::text;
    ELSIF EXISTS (SELECT FROM pg_attribute WHERE attrelid = t AND attname = 'project_id' AND NOT attisdropped) THEN
      conds := conds || 'project_id = $2'::text;
    END IF;
    FOR k IN SELECT * FROM purge_fk_columns(t) WHERE parent <> t AND parent = ANY (doomed) LOOP
      conds := conds || format('(%s) IN (SELECT %s FROM pg_temp.%I)', k.cols, k.refcols, 'purge_' || k.parent::oid);
    END LOOP;
    CONTINUE WHEN cardinality(conds) = 0;
    EXECUTE format('CREATE TEMP TABLE %I ON COMMIT DROP AS SELECT ctid AS purge_tid, * FROM %s WHERE workspace_id = $1 AND (%s)',
      'purge_' || t::oid, t, array_to_string(conds, ' OR ')) USING target_workspace, target;
    -- A row may hang under another doomed row of its own table (subtasks, replies).
    FOR k IN SELECT * FROM purge_fk_columns(t) WHERE parent = t LOOP
      LOOP
        EXECUTE format('INSERT INTO pg_temp.%1$I SELECT ctid, * FROM %2$s WHERE workspace_id = $1 AND (%3$s) IN (SELECT %4$s FROM pg_temp.%1$I)
          AND ctid NOT IN (SELECT purge_tid FROM pg_temp.%1$I)', 'purge_' || t::oid, t, k.cols, k.refcols) USING target_workspace;
        GET DIAGNOSTICS n = ROW_COUNT;
        EXIT WHEN n = 0;
      END LOOP;
    END LOOP;
    doomed := doomed || t;
  END LOOP;
  IF 'issue_attachments'::regclass = ANY (doomed) THEN
    RETURN QUERY EXECUTE format('SELECT id FROM pg_temp.%I', 'purge_' || 'issue_attachments'::regclass::oid);
  END IF;
  -- Delete children first; the project row stays as the tombstone.
  FOREACH t IN ARRAY tables LOOP
    CONTINUE WHEN t = 'projects'::regclass OR NOT t = ANY (doomed);
    EXECUTE format('DELETE FROM %s WHERE ctid IN (SELECT purge_tid FROM pg_temp.%I)', t, 'purge_' || t::oid);
  END LOOP;
END $function$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION purge_project(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION purge_project(uuid, uuid) TO schoty_app;
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION purge_table_order()
 RETURNS regclass[]
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  remaining regclass[];
  ready regclass[];
  ordered regclass[] := '{}';
BEGIN
  SELECT array_agg(c.oid::regclass) INTO remaining FROM pg_class c
  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
    AND EXISTS (SELECT FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'workspace_id' AND NOT a.attisdropped);
  WHILE cardinality(remaining) > 0 LOOP
    SELECT array_agg(t) INTO ready FROM unnest(remaining) t
    WHERE NOT EXISTS (SELECT FROM pg_constraint k WHERE k.contype = 'f' AND k.confrelid = t
      AND k.conrelid <> t AND k.conrelid = ANY (remaining));
    IF ready IS NULL THEN
      RAISE EXCEPTION 'foreign key cycle among %', remaining;
    END IF;
    ordered := ordered || ready;
    remaining := ARRAY(SELECT t FROM unnest(remaining) t WHERE t <> ALL (ready));
  END LOOP;
  RETURN ordered;
END $function$;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION reset_issue_approvals()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET row_security TO 'off'
AS $function$
BEGIN
  DELETE FROM issue_approvals WHERE workspace_id = NEW.workspace_id AND issue_id = NEW.id;
  RETURN NULL;
END;
$function$;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION schoty_index_issue_references(scope_workspace uuid)
 RETURNS void
 LANGUAGE sql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  INSERT INTO issue_references (workspace_id, source_issue_id, source_comment_id, target_issue_id)
  SELECT workspace_id, source_issue_id, source_comment_id, target_issue_id FROM (
    SELECT DISTINCT ON (s.issue_id, s.comment_id, t.id)
      s.workspace_id, s.issue_id AS source_issue_id, s.comment_id AS source_comment_id, t.id AS target_issue_id, s.written_at
    FROM (
      SELECT workspace_id, id AS issue_id, NULL::uuid AS comment_id, description AS doc, updated_at AS written_at FROM issues WHERE workspace_id = scope_workspace
      UNION ALL
      SELECT workspace_id, issue_id, id, body, updated_at FROM issue_comments WHERE workspace_id = scope_workspace AND deleted_at IS NULL AND body IS NOT NULL
    ) s
    CROSS JOIN LATERAL schoty_issue_ref_ids(s.doc) AS r(id)
    JOIN issues t ON t.workspace_id = s.workspace_id AND t.id::text = r.id
    WHERE t.id <> s.issue_id
  ) refs ORDER BY written_at, source_issue_id, source_comment_id NULLS FIRST, target_issue_id
  ON CONFLICT DO NOTHING;
$function$;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION schoty_issue_matches_custom(scope_workspace uuid, scope_issue uuid, scope_project uuid, scope_type text, target_field uuid, operation text, operand jsonb)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT CASE WHEN EXISTS (
    SELECT FROM field_bindings b JOIN project_type_configs t USING (workspace_id,project_id,type_key)
    WHERE (b.workspace_id,b.project_id,b.type_key,b.field_id)=(scope_workspace,scope_project,scope_type,target_field) AND t.active
  ) THEN EXISTS (
    SELECT FROM issue_field_values v
    JOIN field_bindings b ON (b.workspace_id,b.project_id,b.type_key,b.field_id) = (scope_workspace,scope_project,scope_type,v.field_id)
    JOIN project_type_configs p ON (p.workspace_id,p.project_id,p.type_key) = (scope_workspace,scope_project,scope_type) AND p.active
    WHERE (v.workspace_id,v.issue_id,v.field_id) = (scope_workspace,scope_issue,target_field)
      AND CASE
        WHEN v.kind IN ('single-select','multi-select') THEN EXISTS (
          SELECT FROM issue_field_option_values o
          WHERE (o.workspace_id,o.issue_id,o.field_id) = (v.workspace_id,v.issue_id,v.field_id)
            AND o.option_id = (operand->'ids'->>0)::uuid
        )
        WHEN v.kind IN ('user','multi-user') THEN EXISTS (
          SELECT FROM issue_field_user_values u
          JOIN workspace_memberships m ON (m.workspace_id,m.user_id) = (u.workspace_id,u.user_id) AND m.role <> 'guest'
          JOIN users account ON account.id = u.user_id AND account.status = 'active'
          WHERE (u.workspace_id,u.issue_id,u.field_id) = (v.workspace_id,v.issue_id,v.field_id)
            AND u.user_id = (operand->'ids'->>0)::uuid
        )
        WHEN operation = 'eq' THEN v.value = operand
        WHEN operation = 'contains' THEN
          strpos(v.value->>'text', operand->>'text') > 0
        ELSE
          CASE WHEN v.kind = 'decimal' THEN
            CASE operation
              WHEN 'lt' THEN (v.value->>'decimal')::numeric < (operand->>'decimal')::numeric
              WHEN 'lte' THEN (v.value->>'decimal')::numeric <= (operand->>'decimal')::numeric
              WHEN 'gt' THEN (v.value->>'decimal')::numeric > (operand->>'decimal')::numeric
              WHEN 'gte' THEN (v.value->>'decimal')::numeric >= (operand->>'decimal')::numeric
            END
          WHEN v.kind = 'datetime' THEN
            CASE operation
              WHEN 'lt' THEN (v.value->>'dateTime')::timestamptz < (operand->>'dateTime')::timestamptz
              WHEN 'lte' THEN (v.value->>'dateTime')::timestamptz <= (operand->>'dateTime')::timestamptz
              WHEN 'gt' THEN (v.value->>'dateTime')::timestamptz > (operand->>'dateTime')::timestamptz
              WHEN 'gte' THEN (v.value->>'dateTime')::timestamptz >= (operand->>'dateTime')::timestamptz
            END
          ELSE
            CASE operation
              WHEN 'lt' THEN v.value < operand
              WHEN 'lte' THEN v.value <= operand
              WHEN 'gt' THEN v.value > operand
              WHEN 'gte' THEN v.value >= operand
            END
          END
      END
  ) END;
$function$;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION seed_workspace_issue_types()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  INSERT INTO workspace_issue_types (workspace_id, key, name, icon)
  SELECT NEW.id, key, name, key FROM issue_types;
  RETURN NEW;
END;
$function$;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION seed_project_issue_types()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  INSERT INTO project_type_configs (workspace_id, project_id, type_key)
  SELECT NEW.workspace_id, NEW.id, key FROM issue_types;
  RETURN NEW;
END;
$function$;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION stale_ai_reservations(older_than interval, max_rows integer)
 RETURNS TABLE(workspace_id uuid, id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET row_security TO 'off'
AS $function$
  SELECT r.workspace_id, r.id FROM ai_reservations r
  WHERE r.status = 'reserved' AND r.subject_kind = 'model_invocation' AND r.created_at < now() - older_than
    AND NOT EXISTS (SELECT FROM workspaces o WHERE o.id = r.workspace_id AND o.deleted_at IS NOT NULL)
  ORDER BY r.created_at LIMIT max_rows
$function$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION stale_ai_reservations(interval, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION stale_ai_reservations(interval, integer) TO schoty_app;
-- +goose Down
ALTER FUNCTION seed_workspace_issue_types() RENAME TO seed_org_issue_types;

-- +goose StatementBegin
DO $$
BEGIN
  IF to_regclass('river_job') IS NOT NULL THEN
    UPDATE river_job SET args = (args - 'workspace') || jsonb_build_object('org', args->'workspace') WHERE args ? 'workspace';
    UPDATE river_job SET args = (args - 'workspace_id') || jsonb_build_object('org_id', args->'workspace_id') WHERE args ? 'workspace_id';
  END IF;
END $$;
-- +goose StatementEnd

UPDATE outbox_events SET resource_type = 'organization' WHERE resource_type = 'workspace';
UPDATE outbox_events SET type = 'organization.' || substr(type, length('workspace.') + 1) WHERE type LIKE 'workspace.%';
UPDATE audit_events SET target_type = 'organization' WHERE target_type = 'workspace';
UPDATE audit_events SET action = 'organization.' || substr(action, length('workspace.') + 1) WHERE action LIKE 'workspace.%';

ALTER TABLE ai_budgets DROP CONSTRAINT ai_budgets_scope_check, DROP CONSTRAINT ai_budgets_check1;
UPDATE ai_budgets SET scope = 'org' WHERE scope = 'workspace';
ALTER TABLE ai_budgets ADD CONSTRAINT ai_budgets_scope_check CHECK (scope IN ('org', 'project', 'user', 'agent')),
  ADD CONSTRAINT ai_budgets_check1 CHECK ((scope = 'org') = (scope_id IS NULL));
ALTER TABLE dashboards DROP CONSTRAINT dashboards_scope_check;
UPDATE dashboards SET scope = 'organization' WHERE scope = 'workspace';
ALTER TABLE dashboards ADD CONSTRAINT dashboards_scope_check CHECK (scope IN ('personal', 'project', 'organization'));
ALTER TABLE saved_views DROP CONSTRAINT saved_views_scope_check;
UPDATE saved_views SET scope = 'organization' WHERE scope = 'workspace';
ALTER TABLE saved_views ADD CONSTRAINT saved_views_scope_check CHECK (scope IN ('personal', 'team', 'project', 'organization'));
ALTER TABLE projects DROP CONSTRAINT projects_visibility_check;
UPDATE projects SET visibility = 'organization' WHERE visibility = 'workspace';
ALTER TABLE projects ADD CONSTRAINT projects_visibility_check CHECK (visibility IN ('private', 'organization'));

-- +goose StatementBegin
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT p.polname, p.polrelid::regclass AS tbl,
                  pg_get_expr(p.polqual, p.polrelid) AS qual, pg_get_expr(p.polwithcheck, p.polrelid) AS chk
           FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
           WHERE c.relnamespace = 'public'::regnamespace LOOP
    IF r.qual LIKE '%schoty.workspace_id%' THEN
      EXECUTE format('ALTER POLICY %I ON %s USING (%s)', r.polname, r.tbl, replace(r.qual, 'schoty.workspace_id', 'schoty.org_id'));
    END IF;
    IF r.chk LIKE '%schoty.workspace_id%' THEN
      EXECUTE format('ALTER POLICY %I ON %s WITH CHECK (%s)', r.polname, r.tbl, replace(r.chk, 'schoty.workspace_id', 'schoty.org_id'));
    END IF;
  END LOOP;
  FOR r IN SELECT c.relname FROM pg_class c
           WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'i' AND c.relname ~ '(^|_)workspaces?(_|$)' LOOP
    EXECUTE format('ALTER INDEX %I RENAME TO %I', r.relname,
      regexp_replace(regexp_replace(r.relname, 'workspaces', 'organizations', 'g'), '(^|_)workspace(_|$)', '\1org\2', 'g'));
  END LOOP;
  FOR r IN SELECT c.conrelid::regclass AS tbl, c.conname FROM pg_constraint c
           WHERE c.connamespace = 'public'::regnamespace AND c.conname ~ '(^|_)workspaces?(_|$)' LOOP
    EXECUTE format('ALTER TABLE %s RENAME CONSTRAINT %I TO %I', r.tbl, r.conname,
      regexp_replace(regexp_replace(r.conname, 'workspaces', 'organizations', 'g'), '(^|_)workspace(_|$)', '\1org\2', 'g'));
  END LOOP;
END $$;
-- +goose StatementEnd

ALTER TABLE agent_approvals RENAME COLUMN workspace_id TO org_id;
ALTER TABLE agent_profiles RENAME COLUMN workspace_id TO org_id;
ALTER TABLE agent_run_events RENAME COLUMN workspace_id TO org_id;
ALTER TABLE agent_run_live_activities RENAME COLUMN workspace_id TO org_id;
ALTER TABLE agent_run_stages RENAME COLUMN workspace_id TO org_id;
ALTER TABLE agent_run_usage RENAME COLUMN workspace_id TO org_id;
ALTER TABLE agent_runs RENAME COLUMN workspace_id TO org_id;
ALTER TABLE ai_budgets RENAME COLUMN workspace_id TO org_id;
ALTER TABLE ai_reservations RENAME COLUMN workspace_id TO org_id;
ALTER TABLE api_tokens RENAME COLUMN workspace_id TO org_id;
ALTER TABLE audit_events RENAME COLUMN workspace_id TO org_id;
ALTER TABLE automation_rule_versions RENAME COLUMN workspace_id TO org_id;
ALTER TABLE automation_rules RENAME COLUMN workspace_id TO org_id;
ALTER TABLE automation_runs RENAME COLUMN workspace_id TO org_id;
ALTER TABLE automation_steps RENAME COLUMN workspace_id TO org_id;
ALTER TABLE board_columns RENAME COLUMN workspace_id TO org_id;
ALTER TABLE board_ranks RENAME COLUMN workspace_id TO org_id;
ALTER TABLE bulk_edit_receipts RENAME COLUMN workspace_id TO org_id;
ALTER TABLE collaboration_receipts RENAME COLUMN workspace_id TO org_id;
ALTER TABLE column_status_mappings RENAME COLUMN workspace_id TO org_id;
ALTER TABLE comment_revisions RENAME COLUMN workspace_id TO org_id;
ALTER TABLE csv_imports RENAME COLUMN workspace_id TO org_id;
ALTER TABLE custom_field_defs RENAME COLUMN workspace_id TO org_id;
ALTER TABLE custom_field_options RENAME COLUMN workspace_id TO org_id;
ALTER TABLE dashboards RENAME COLUMN workspace_id TO org_id;
ALTER TABLE document_mentions RENAME COLUMN workspace_id TO org_id;
ALTER TABLE field_bindings RENAME COLUMN workspace_id TO org_id;
ALTER TABLE git_checks RENAME COLUMN workspace_id TO org_id;
ALTER TABLE git_connections RENAME COLUMN workspace_id TO org_id;
ALTER TABLE git_deliveries RENAME COLUMN workspace_id TO org_id;
ALTER TABLE git_links RENAME COLUMN workspace_id TO org_id;
ALTER TABLE git_repositories RENAME COLUMN workspace_id TO org_id;
ALTER TABLE issue_activity RENAME COLUMN workspace_id TO org_id;
ALTER TABLE issue_aliases RENAME COLUMN workspace_id TO org_id;
ALTER TABLE issue_approvals RENAME COLUMN workspace_id TO org_id;
ALTER TABLE issue_assignees RENAME COLUMN workspace_id TO org_id;
ALTER TABLE issue_attachments RENAME COLUMN workspace_id TO org_id;
ALTER TABLE issue_comments RENAME COLUMN workspace_id TO org_id;
ALTER TABLE issue_field_option_values RENAME COLUMN workspace_id TO org_id;
ALTER TABLE issue_field_user_values RENAME COLUMN workspace_id TO org_id;
ALTER TABLE issue_field_values RENAME COLUMN workspace_id TO org_id;
ALTER TABLE issue_labels RENAME COLUMN workspace_id TO org_id;
ALTER TABLE issue_mutation_receipts RENAME COLUMN workspace_id TO org_id;
ALTER TABLE issue_references RENAME COLUMN workspace_id TO org_id;
ALTER TABLE issue_relations RENAME COLUMN workspace_id TO org_id;
ALTER TABLE issue_templates RENAME COLUMN workspace_id TO org_id;
ALTER TABLE issue_watchers RENAME COLUMN workspace_id TO org_id;
ALTER TABLE issues RENAME COLUMN workspace_id TO org_id;
ALTER TABLE labels RENAME COLUMN workspace_id TO org_id;
ALTER TABLE milestones RENAME COLUMN workspace_id TO org_id;
ALTER TABLE model_invocations RENAME COLUMN workspace_id TO org_id;
ALTER TABLE model_providers RENAME COLUMN workspace_id TO org_id;
ALTER TABLE notification_preferences RENAME COLUMN workspace_id TO org_id;
ALTER TABLE notification_rules RENAME COLUMN workspace_id TO org_id;
ALTER TABLE notifications RENAME COLUMN workspace_id TO org_id;
ALTER TABLE outbox_dispatches RENAME COLUMN workspace_id TO org_id;
ALTER TABLE outbox_events RENAME COLUMN workspace_id TO org_id;
ALTER TABLE pipeline_versions RENAME COLUMN workspace_id TO org_id;
ALTER TABLE pipelines RENAME COLUMN workspace_id TO org_id;
ALTER TABLE plugin_deliveries RENAME COLUMN workspace_id TO org_id;
ALTER TABLE plugin_installs RENAME COLUMN workspace_id TO org_id;
ALTER TABLE project_counters RENAME COLUMN workspace_id TO org_id;
ALTER TABLE project_grants RENAME COLUMN workspace_id TO org_id;
ALTER TABLE project_repositories RENAME COLUMN workspace_id TO org_id;
ALTER TABLE project_type_configs RENAME COLUMN workspace_id TO org_id;
ALTER TABLE projects RENAME COLUMN workspace_id TO org_id;
ALTER TABLE publications RENAME COLUMN workspace_id TO org_id;
ALTER TABLE recurrence_occurrences RENAME COLUMN workspace_id TO org_id;
ALTER TABLE recurrence_rules RENAME COLUMN workspace_id TO org_id;
ALTER TABLE reschedule_plans RENAME COLUMN workspace_id TO org_id;
ALTER TABLE saved_views RENAME COLUMN workspace_id TO org_id;
ALTER TABLE service_identities RENAME COLUMN workspace_id TO org_id;
ALTER TABLE team_memberships RENAME COLUMN workspace_id TO org_id;
ALTER TABLE teams RENAME COLUMN workspace_id TO org_id;
ALTER TABLE view_creation_receipts RENAME COLUMN workspace_id TO org_id;
ALTER TABLE workflow_mutation_receipts RENAME COLUMN workspace_id TO org_id;
ALTER TABLE workflow_versions RENAME COLUMN workspace_id TO org_id;
ALTER TABLE workflows RENAME COLUMN workspace_id TO org_id;
ALTER TABLE workspace_invites RENAME COLUMN workspace_id TO org_id;
ALTER TABLE workspace_issue_types RENAME COLUMN workspace_id TO org_id;
ALTER TABLE workspace_memberships RENAME COLUMN workspace_id TO org_id;

ALTER TRIGGER workspace_issue_types ON workspaces RENAME TO organization_issue_types;
ALTER TABLE workspace_issue_types RENAME TO org_issue_types;
ALTER TABLE workspace_invites RENAME TO org_invites;
ALTER TABLE workspace_memberships RENAME TO org_memberships;
ALTER TABLE workspaces RENAME TO organizations;
DROP FUNCTION api_token_principal(bytea);
DROP FUNCTION attachment_usage_by_workspace();
DROP FUNCTION due_automation_rules(timestamp with time zone, integer);
DROP FUNCTION due_git_repositories(integer);
DROP FUNCTION due_recurrence_rules(timestamp with time zone, integer);
DROP FUNCTION expired_agent_approvals(integer);
DROP FUNCTION expired_agent_leases(integer);
DROP FUNCTION pending_notification_emails(integer);
DROP FUNCTION public_publication(bytea, text);
DROP FUNCTION purge_workspace(uuid);
DROP FUNCTION purge_project(uuid, uuid);
DROP FUNCTION schoty_index_issue_references(uuid);
DROP FUNCTION schoty_issue_matches_custom(uuid, uuid, uuid, text, uuid, text, jsonb);
DROP FUNCTION stale_ai_reservations(interval, integer);
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION api_token_principal(hash bytea)
 RETURNS TABLE(id uuid, org_id uuid, user_id uuid, scopes text[], last_used_at timestamp with time zone, run_id uuid, run_project uuid, run_tools text[], plan_hash bytea)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET row_security TO 'off'
AS $function$
  SELECT t.id, t.org_id, t.user_id, t.scopes, t.last_used_at, t.run_id, r.project_id, t.run_tools, t.plan_hash
  FROM api_tokens t JOIN users u ON u.id = t.user_id
  LEFT JOIN agent_runs r ON r.org_id = t.org_id AND r.id = t.run_id
  WHERE t.token_hash = hash AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at > now()) AND u.status = 'active'
    AND (t.run_id IS NULL OR r.fence = t.run_fence AND r.state IN ('leased', 'running', 'waiting_approval') AND r.lease_expires_at > now())
    AND NOT EXISTS (SELECT FROM organizations o WHERE o.id = t.org_id AND o.deleted_at IS NOT NULL)
$function$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION api_token_principal(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION api_token_principal(bytea) TO schoty_app;
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION attachment_usage_by_org()
 RETURNS TABLE(org_id uuid, bytes bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET row_security TO 'off'
AS $function$
  SELECT o.id, COALESCE(sum(a.byte_size), 0)::bigint
  FROM organizations o LEFT JOIN issue_attachments a ON a.org_id = o.id AND a.state <> 'deleted'
  GROUP BY o.id
$function$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION attachment_usage_by_org() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION attachment_usage_by_org() TO schoty_app;
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION due_automation_rules(at timestamp with time zone, max_rows integer)
 RETURNS TABLE(org_id uuid, id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET row_security TO 'off'
AS $function$
  SELECT r.org_id, r.id FROM automation_rules r
  WHERE r.enabled AND r.next_run_at <= at
    AND NOT EXISTS (SELECT FROM organizations o WHERE o.id = r.org_id AND o.deleted_at IS NOT NULL)
    AND NOT EXISTS (SELECT FROM projects pr WHERE (pr.org_id, pr.id) = (r.org_id, r.project_id) AND pr.deleted_at IS NOT NULL)
  ORDER BY r.next_run_at LIMIT max_rows
$function$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION due_automation_rules(timestamp with time zone, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION due_automation_rules(timestamp with time zone, integer) TO schoty_app;
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION due_git_repositories(max_rows integer)
 RETURNS TABLE(org_id uuid, id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET row_security TO 'off'
AS $function$
  SELECT r.org_id, r.id FROM git_repositories r
  JOIN git_connections c ON (c.org_id, c.id) = (r.org_id, r.connection_id)
  WHERE NOT c.paused AND r.next_poll_at <= now() AND (r.rate_limited_until IS NULL OR r.rate_limited_until <= now())
    AND NOT EXISTS (SELECT FROM organizations o WHERE o.id = r.org_id AND o.deleted_at IS NOT NULL)
  ORDER BY r.next_poll_at LIMIT max_rows
$function$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION due_git_repositories(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION due_git_repositories(integer) TO schoty_app;
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION due_recurrence_rules(at timestamp with time zone, max_rows integer)
 RETURNS TABLE(org_id uuid, id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET row_security TO 'off'
AS $function$
  SELECT r.org_id, r.id FROM recurrence_rules r
  WHERE r.state = 'active' AND r.next_at <= at
    AND NOT EXISTS (SELECT FROM organizations o WHERE o.id = r.org_id AND o.deleted_at IS NOT NULL)
    AND NOT EXISTS (SELECT FROM projects pr WHERE (pr.org_id, pr.id) = (r.org_id, r.project_id) AND pr.deleted_at IS NOT NULL)
  ORDER BY r.next_at LIMIT max_rows
$function$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION due_recurrence_rules(timestamp with time zone, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION due_recurrence_rules(timestamp with time zone, integer) TO schoty_app;
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION expired_agent_approvals(max_rows integer)
 RETURNS TABLE(org_id uuid, id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET row_security TO 'off'
AS $function$
  SELECT a.org_id, a.id FROM agent_approvals a WHERE a.state = 'pending' AND a.expires_at < now()
    AND NOT EXISTS (SELECT FROM organizations o WHERE o.id = a.org_id AND o.deleted_at IS NOT NULL)
  ORDER BY a.expires_at LIMIT max_rows
$function$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION expired_agent_approvals(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION expired_agent_approvals(integer) TO schoty_app;
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION expired_agent_leases(max_rows integer)
 RETURNS TABLE(org_id uuid, id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET row_security TO 'off'
AS $function$
  SELECT r.org_id, r.id FROM agent_runs r
  WHERE r.state IN ('leased', 'running', 'waiting_approval', 'cancel_requested') AND r.lease_expires_at < now()
    AND NOT EXISTS (SELECT FROM organizations o WHERE o.id = r.org_id AND o.deleted_at IS NOT NULL)
  ORDER BY r.lease_expires_at LIMIT max_rows
$function$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION expired_agent_leases(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION expired_agent_leases(integer) TO schoty_app;
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION outbox_event_project()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW.resource_type = 'issue' THEN
    SELECT i.project_id INTO NEW.project_id FROM issues i WHERE i.org_id = NEW.org_id AND i.id = NEW.resource_id;
  END IF;
  RETURN NEW;
END $function$;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION pending_notification_emails(max_rows integer)
 RETURNS TABLE(org_id uuid, id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET row_security TO 'off'
AS $function$
  SELECT n.org_id, n.id FROM notifications n WHERE n.email_state = 'pending'
    AND NOT EXISTS (SELECT FROM organizations o WHERE o.id = n.org_id AND o.deleted_at IS NOT NULL)
  ORDER BY n.id LIMIT max_rows
$function$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION pending_notification_emails(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pending_notification_emails(integer) TO schoty_app;
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION public_publication(hash bytea, public_slug text)
 RETURNS TABLE(org_id uuid, id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET row_security TO 'off'
AS $function$
  SELECT p.org_id, p.id FROM publications p
  WHERE p.active AND p.deleted_at IS NULL AND (p.token_hash = hash OR p.slug = public_slug)
    AND NOT EXISTS (SELECT FROM organizations o WHERE o.id = p.org_id AND o.deleted_at IS NOT NULL)
    AND NOT EXISTS (SELECT FROM projects pr WHERE (pr.org_id, pr.id) = (p.org_id, p.project_id) AND pr.deleted_at IS NOT NULL)
$function$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION public_publication(bytea, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public_publication(bytea, text) TO schoty_app;
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION purge_organization(target uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET row_security TO 'off'
AS $function$
DECLARE
  t regclass;
BEGIN
  PERFORM FROM organizations WHERE id = target AND deleted_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'organization is not deleted' USING ERRCODE = 'no_data_found';
  END IF;
  FOREACH t IN ARRAY purge_table_order() LOOP
    EXECUTE format('DELETE FROM %s WHERE org_id = $1', t) USING target;
  END LOOP;
  DELETE FROM organizations WHERE id = target;
END $function$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION purge_organization(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION purge_organization(uuid) TO schoty_app;
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION purge_project(target_org uuid, target uuid)
 RETURNS SETOF uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET row_security TO 'off'
AS $function$
DECLARE
  tables regclass[] := purge_table_order();
  t regclass;
  k record;
  doomed regclass[] := '{}';
  conds text[];
  n bigint;
BEGIN
  UPDATE projects SET purged_at = statement_timestamp(), name = key, version = version + 1
  WHERE org_id = target_org AND id = target AND deleted_at IS NOT NULL AND purged_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'project is not deleted' USING ERRCODE = 'no_data_found';
  END IF;
  -- References without a foreign key: the project's budgets go; its AI spend stays in the
  -- organization's, user's and agent's budgets, no longer attributed to the project.
  DELETE FROM ai_budgets WHERE org_id = target_org AND scope = 'project' AND scope_id = target;
  UPDATE ai_reservations SET project_id = NULL WHERE org_id = target_org AND project_id = target;
  -- Collect, parents first, each table's doomed rows into pg_temp.purge_<oid>.
  FOR i IN REVERSE cardinality(tables)..1 LOOP
    t := tables[i];
    conds := '{}';
    IF t = 'projects'::regclass THEN
      conds := conds || 'id = $2'::text;
    ELSIF EXISTS (SELECT FROM pg_attribute WHERE attrelid = t AND attname = 'project_id' AND NOT attisdropped) THEN
      conds := conds || 'project_id = $2'::text;
    END IF;
    FOR k IN SELECT * FROM purge_fk_columns(t) WHERE parent <> t AND parent = ANY (doomed) LOOP
      conds := conds || format('(%s) IN (SELECT %s FROM pg_temp.%I)', k.cols, k.refcols, 'purge_' || k.parent::oid);
    END LOOP;
    CONTINUE WHEN cardinality(conds) = 0;
    EXECUTE format('CREATE TEMP TABLE %I ON COMMIT DROP AS SELECT ctid AS purge_tid, * FROM %s WHERE org_id = $1 AND (%s)',
      'purge_' || t::oid, t, array_to_string(conds, ' OR ')) USING target_org, target;
    -- A row may hang under another doomed row of its own table (subtasks, replies).
    FOR k IN SELECT * FROM purge_fk_columns(t) WHERE parent = t LOOP
      LOOP
        EXECUTE format('INSERT INTO pg_temp.%1$I SELECT ctid, * FROM %2$s WHERE org_id = $1 AND (%3$s) IN (SELECT %4$s FROM pg_temp.%1$I)
          AND ctid NOT IN (SELECT purge_tid FROM pg_temp.%1$I)', 'purge_' || t::oid, t, k.cols, k.refcols) USING target_org;
        GET DIAGNOSTICS n = ROW_COUNT;
        EXIT WHEN n = 0;
      END LOOP;
    END LOOP;
    doomed := doomed || t;
  END LOOP;
  IF 'issue_attachments'::regclass = ANY (doomed) THEN
    RETURN QUERY EXECUTE format('SELECT id FROM pg_temp.%I', 'purge_' || 'issue_attachments'::regclass::oid);
  END IF;
  -- Delete children first; the project row stays as the tombstone.
  FOREACH t IN ARRAY tables LOOP
    CONTINUE WHEN t = 'projects'::regclass OR NOT t = ANY (doomed);
    EXECUTE format('DELETE FROM %s WHERE ctid IN (SELECT purge_tid FROM pg_temp.%I)', t, 'purge_' || t::oid);
  END LOOP;
END $function$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION purge_project(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION purge_project(uuid, uuid) TO schoty_app;
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION purge_table_order()
 RETURNS regclass[]
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  remaining regclass[];
  ready regclass[];
  ordered regclass[] := '{}';
BEGIN
  SELECT array_agg(c.oid::regclass) INTO remaining FROM pg_class c
  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
    AND EXISTS (SELECT FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'org_id' AND NOT a.attisdropped);
  WHILE cardinality(remaining) > 0 LOOP
    SELECT array_agg(t) INTO ready FROM unnest(remaining) t
    WHERE NOT EXISTS (SELECT FROM pg_constraint k WHERE k.contype = 'f' AND k.confrelid = t
      AND k.conrelid <> t AND k.conrelid = ANY (remaining));
    IF ready IS NULL THEN
      RAISE EXCEPTION 'foreign key cycle among %', remaining;
    END IF;
    ordered := ordered || ready;
    remaining := ARRAY(SELECT t FROM unnest(remaining) t WHERE t <> ALL (ready));
  END LOOP;
  RETURN ordered;
END $function$;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION reset_issue_approvals()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET row_security TO 'off'
AS $function$
BEGIN
  DELETE FROM issue_approvals WHERE org_id = NEW.org_id AND issue_id = NEW.id;
  RETURN NULL;
END;
$function$;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION schoty_index_issue_references(scope_org uuid)
 RETURNS void
 LANGUAGE sql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  INSERT INTO issue_references (org_id, source_issue_id, source_comment_id, target_issue_id)
  SELECT org_id, source_issue_id, source_comment_id, target_issue_id FROM (
    SELECT DISTINCT ON (s.issue_id, s.comment_id, t.id)
      s.org_id, s.issue_id AS source_issue_id, s.comment_id AS source_comment_id, t.id AS target_issue_id, s.written_at
    FROM (
      SELECT org_id, id AS issue_id, NULL::uuid AS comment_id, description AS doc, updated_at AS written_at FROM issues WHERE org_id = scope_org
      UNION ALL
      SELECT org_id, issue_id, id, body, updated_at FROM issue_comments WHERE org_id = scope_org AND deleted_at IS NULL AND body IS NOT NULL
    ) s
    CROSS JOIN LATERAL schoty_issue_ref_ids(s.doc) AS r(id)
    JOIN issues t ON t.org_id = s.org_id AND t.id::text = r.id
    WHERE t.id <> s.issue_id
  ) refs ORDER BY written_at, source_issue_id, source_comment_id NULLS FIRST, target_issue_id
  ON CONFLICT DO NOTHING;
$function$;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION schoty_issue_matches_custom(scope_org uuid, scope_issue uuid, scope_project uuid, scope_type text, target_field uuid, operation text, operand jsonb)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT CASE WHEN EXISTS (
    SELECT FROM field_bindings b JOIN project_type_configs t USING (org_id,project_id,type_key)
    WHERE (b.org_id,b.project_id,b.type_key,b.field_id)=(scope_org,scope_project,scope_type,target_field) AND t.active
  ) THEN EXISTS (
    SELECT FROM issue_field_values v
    JOIN field_bindings b ON (b.org_id,b.project_id,b.type_key,b.field_id) = (scope_org,scope_project,scope_type,v.field_id)
    JOIN project_type_configs p ON (p.org_id,p.project_id,p.type_key) = (scope_org,scope_project,scope_type) AND p.active
    WHERE (v.org_id,v.issue_id,v.field_id) = (scope_org,scope_issue,target_field)
      AND CASE
        WHEN v.kind IN ('single-select','multi-select') THEN EXISTS (
          SELECT FROM issue_field_option_values o
          WHERE (o.org_id,o.issue_id,o.field_id) = (v.org_id,v.issue_id,v.field_id)
            AND o.option_id = (operand->'ids'->>0)::uuid
        )
        WHEN v.kind IN ('user','multi-user') THEN EXISTS (
          SELECT FROM issue_field_user_values u
          JOIN org_memberships m ON (m.org_id,m.user_id) = (u.org_id,u.user_id) AND m.role <> 'guest'
          JOIN users account ON account.id = u.user_id AND account.status = 'active'
          WHERE (u.org_id,u.issue_id,u.field_id) = (v.org_id,v.issue_id,v.field_id)
            AND u.user_id = (operand->'ids'->>0)::uuid
        )
        WHEN operation = 'eq' THEN v.value = operand
        WHEN operation = 'contains' THEN
          strpos(v.value->>'text', operand->>'text') > 0
        ELSE
          CASE WHEN v.kind = 'decimal' THEN
            CASE operation
              WHEN 'lt' THEN (v.value->>'decimal')::numeric < (operand->>'decimal')::numeric
              WHEN 'lte' THEN (v.value->>'decimal')::numeric <= (operand->>'decimal')::numeric
              WHEN 'gt' THEN (v.value->>'decimal')::numeric > (operand->>'decimal')::numeric
              WHEN 'gte' THEN (v.value->>'decimal')::numeric >= (operand->>'decimal')::numeric
            END
          WHEN v.kind = 'datetime' THEN
            CASE operation
              WHEN 'lt' THEN (v.value->>'dateTime')::timestamptz < (operand->>'dateTime')::timestamptz
              WHEN 'lte' THEN (v.value->>'dateTime')::timestamptz <= (operand->>'dateTime')::timestamptz
              WHEN 'gt' THEN (v.value->>'dateTime')::timestamptz > (operand->>'dateTime')::timestamptz
              WHEN 'gte' THEN (v.value->>'dateTime')::timestamptz >= (operand->>'dateTime')::timestamptz
            END
          ELSE
            CASE operation
              WHEN 'lt' THEN v.value < operand
              WHEN 'lte' THEN v.value <= operand
              WHEN 'gt' THEN v.value > operand
              WHEN 'gte' THEN v.value >= operand
            END
          END
      END
  ) END;
$function$;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION seed_org_issue_types()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  INSERT INTO org_issue_types (org_id, key, name, icon)
  SELECT NEW.id, key, name, key FROM issue_types;
  RETURN NEW;
END;
$function$;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION seed_project_issue_types()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  INSERT INTO project_type_configs (org_id, project_id, type_key)
  SELECT NEW.org_id, NEW.id, key FROM issue_types;
  RETURN NEW;
END;
$function$;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION stale_ai_reservations(older_than interval, max_rows integer)
 RETURNS TABLE(org_id uuid, id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET row_security TO 'off'
AS $function$
  SELECT r.org_id, r.id FROM ai_reservations r
  WHERE r.status = 'reserved' AND r.subject_kind = 'model_invocation' AND r.created_at < now() - older_than
    AND NOT EXISTS (SELECT FROM organizations o WHERE o.id = r.org_id AND o.deleted_at IS NOT NULL)
  ORDER BY r.created_at LIMIT max_rows
$function$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION stale_ai_reservations(interval, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION stale_ai_reservations(interval, integer) TO schoty_app;
-- +goose Up
-- Permanent purge of a soft-deleted organization or project (ADR 0082). The functions read
-- the foreign keys at run time, so a table added later is purged without changing them.
-- A purged project stays as a tombstone row (purged_at, name scrubbed to its key) so that
-- its key and slug are never reused and old issue keys never resolve to new issues.
ALTER TABLE projects ADD COLUMN purged_at timestamptz;
ALTER TABLE projects ADD CONSTRAINT projects_purged_deleted CHECK (purged_at IS NULL OR deleted_at IS NOT NULL);

-- +goose StatementBegin
-- Every table with an org_id column, children before parents, so each DELETE satisfies the
-- NO ACTION and RESTRICT foreign keys of the tables still to come. A cycle across tables
-- (none exists) is refused rather than guessed.
CREATE FUNCTION purge_table_order() RETURNS regclass[]
LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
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
END $$;

-- The columns of each foreign key from child to a parent that deletes must follow: SET NULL
-- and SET DEFAULT keys only clear the child, so they are left to PostgreSQL.
CREATE FUNCTION purge_fk_columns(child regclass)
RETURNS TABLE (parent regclass, cols text, refcols text)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT k.confrelid::regclass,
    (SELECT string_agg(quote_ident(a.attname), ', ' ORDER BY x.i) FROM unnest(k.conkey) WITH ORDINALITY x(n, i)
      JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = x.n),
    (SELECT string_agg(quote_ident(a.attname), ', ' ORDER BY x.i) FROM unnest(k.confkey) WITH ORDINALITY x(n, i)
      JOIN pg_attribute a ON a.attrelid = k.confrelid AND a.attnum = x.n)
  FROM pg_constraint k WHERE k.contype = 'f' AND k.conrelid = child AND k.confdeltype NOT IN ('n', 'd')
$$;

-- Deletes every row of a soft-deleted organization, its security audit included, then the
-- organization itself. The caller records the purge and removes its files.
CREATE FUNCTION purge_organization(target uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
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
END $$;

-- Deletes a soft-deleted project's rows and every row that depends on them through a
-- foreign key (cross-project links, notifications, project-scoped views and labels), plus
-- rows of tables that name the project without a foreign key. The organization's audit
-- events stay. Returns the ids of the deleted attachments, whose files the caller removes.
CREATE FUNCTION purge_project(target_org uuid, target uuid) RETURNS SETOF uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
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
END $$;

-- +goose StatementEnd

REVOKE ALL ON FUNCTION purge_table_order(), purge_fk_columns(regclass) FROM PUBLIC;
REVOKE ALL ON FUNCTION purge_organization(uuid), purge_project(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION purge_organization(uuid), purge_project(uuid, uuid) TO schoty_app;

-- +goose Down
DROP FUNCTION purge_project(uuid, uuid);
DROP FUNCTION purge_organization(uuid);
DROP FUNCTION purge_fk_columns(regclass);
DROP FUNCTION purge_table_order();
ALTER TABLE projects DROP CONSTRAINT projects_purged_deleted;
ALTER TABLE projects DROP COLUMN purged_at;

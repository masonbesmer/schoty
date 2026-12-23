-- +goose Up
-- ADR 0181 (QA P24-006): an import creates disabled accounts for the archive's people who have none here, so
-- that their work keeps its author. import_workspaces marks such an account and names the workspaces it stands
-- in for; NULL on every other account. Once its workspaces are purged and nothing refers to it, it goes too.
ALTER TABLE users ADD COLUMN import_workspaces uuid[];

-- Accounts of earlier imports are told apart by the reserved address only the importer makes. An account made
-- for a person's real address is not marked: it could be one an administrator disabled.
UPDATE users SET import_workspaces = '{}'
WHERE kind = 'person' AND status = 'disabled' AND NOT is_instance_admin
  AND email_normalized ~ '^former-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}@import\.invalid$';

-- An account somebody takes into use, or gives another address, is a person's from then on.
-- +goose StatementBegin
CREATE FUNCTION import_placeholder_taken() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.import_workspaces := NULL;
  RETURN NEW;
END $$;
-- +goose StatementEnd
CREATE TRIGGER import_placeholder_taken BEFORE UPDATE OF status, email_normalized, is_instance_admin ON users
FOR EACH ROW WHEN (OLD.import_workspaces IS NOT NULL
  AND (NEW.status = 'active' OR NEW.is_instance_admin OR NEW.email_normalized <> OLD.email_normalized))
EXECUTE FUNCTION import_placeholder_taken();

-- Deletes the placeholders whose workspaces are all gone and that no row of any table refers to (memberships,
-- authorship, credentials, sessions, audit), and returns how many. The foreign keys are read at run time, as in
-- purge_table_order, so a table added later counts too. An import that is using a placeholder holds a lock on
-- it, and it is skipped.
-- +goose StatementBegin
CREATE FUNCTION purge_import_placeholders() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
DECLARE
  doomed uuid[];
  k record;
  removed integer;
BEGIN
  SELECT array_agg(id) INTO doomed FROM (
    SELECT u.id FROM users u
    WHERE u.import_workspaces IS NOT NULL AND u.kind = 'person' AND u.status = 'disabled' AND NOT u.is_instance_admin
      AND NOT EXISTS (SELECT FROM workspaces w WHERE w.id = ANY (u.import_workspaces))
    FOR UPDATE SKIP LOCKED) free;
  FOR k IN SELECT c.conrelid::regclass AS child, a.attname AS col FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    WHERE c.contype = 'f' AND c.confrelid = 'users'::regclass
  LOOP
    EXIT WHEN doomed IS NULL;
    EXECUTE format('SELECT array_agg(d) FROM unnest($1) d WHERE NOT EXISTS (SELECT FROM %s t WHERE t.%I = d)', k.child, k.col)
      INTO doomed USING doomed;
  END LOOP;
  -- Each deleted account is looked up once in every table that may refer to one, and some of those are large. The rest
  -- goes with the next run of the cleanup job.
  DELETE FROM users WHERE id = ANY (doomed[1:100]);
  GET DIAGNOSTICS removed = ROW_COUNT;
  RETURN removed;
END $$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION purge_import_placeholders() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION purge_import_placeholders() TO schoty_app;

-- +goose Down
DROP FUNCTION purge_import_placeholders();
DROP TRIGGER import_placeholder_taken ON users;
DROP FUNCTION import_placeholder_taken();
ALTER TABLE users DROP COLUMN import_workspaces;

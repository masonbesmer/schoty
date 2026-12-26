-- +goose Up
-- ADR 0203: a run that failed or was canceled can be deleted. The app role still cannot delete a run's events, usage or
-- approvals by itself: this function removes a whole run, in the tenant of the transaction, and only one that ended so.
-- What the run spent stays in ai_reservations; run tokens and Live Activities go with the run, and a run that followed
-- it up loses the reference (foreign keys).
-- +goose StatementBegin
CREATE FUNCTION delete_agent_run(target_workspace uuid, target uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
BEGIN
  IF target_workspace IS DISTINCT FROM NULLIF(current_setting('schoty.workspace_id', true), '')::uuid THEN
    RETURN false;
  END IF;
  PERFORM FROM agent_runs WHERE workspace_id = target_workspace AND id = target AND state IN ('failed', 'canceled') FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  DELETE FROM agent_approvals WHERE workspace_id = target_workspace AND run_id = target;
  DELETE FROM agent_run_usage WHERE workspace_id = target_workspace AND run_id = target;
  DELETE FROM agent_run_events WHERE workspace_id = target_workspace AND run_id = target;
  DELETE FROM agent_run_stages WHERE workspace_id = target_workspace AND run_id = target;
  DELETE FROM agent_runs WHERE workspace_id = target_workspace AND id = target;
  RETURN true;
END $$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION delete_agent_run(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION delete_agent_run(uuid, uuid) TO schoty_app;

-- +goose Down
DROP FUNCTION delete_agent_run(uuid, uuid);

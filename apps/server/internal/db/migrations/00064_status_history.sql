-- +goose Up
-- ADR 0093: open transitions and status history.
--
-- workflows.open_transitions: issues may move from any status to any other status of the
-- workflow. On for every workflow, existing ones included; admins turn it off per workflow.
--
-- issue_status_changes: one row per status change of an issue, written by a trigger in the
-- changing transaction whatever path changed it (transition, board, bulk, automation, import,
-- workflow publication). version is the issue version the change produced, so an activity
-- entry of that version can show the values. from_status NULL marks the first known status of
-- an issue whose earlier history was not recorded (the backfill below).
ALTER TABLE workflows ADD COLUMN open_transitions boolean NOT NULL DEFAULT true;

CREATE TABLE issue_status_changes (
  workspace_id uuid NOT NULL,
  issue_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT uuidv7(),
  from_status text,
  to_status text NOT NULL,
  version bigint NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (workspace_id, issue_id, id),
  FOREIGN KEY (workspace_id, issue_id) REFERENCES issues (workspace_id, id) ON DELETE CASCADE
);
ALTER TABLE issue_status_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE issue_status_changes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON issue_status_changes TO schoty_app
  USING (workspace_id = NULLIF(current_setting('schoty.workspace_id', true), '')::uuid)
  WITH CHECK (workspace_id = NULLIF(current_setting('schoty.workspace_id', true), '')::uuid);
-- INSERT for workspace import, which copies exported rows.
GRANT SELECT, INSERT ON issue_status_changes TO schoty_app;

-- As reset_issue_approvals: runs as the owner without row-level security, keyed on the
-- changed issue, so no transaction setting can filter or redirect it.
-- +goose StatementBegin
CREATE FUNCTION record_issue_status_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
BEGIN
  INSERT INTO issue_status_changes (workspace_id, issue_id, from_status, to_status, version)
  VALUES (NEW.workspace_id, NEW.id, OLD.status, NEW.status, NEW.version);
  RETURN NULL;
END;
$$;
-- +goose StatementEnd
CREATE TRIGGER issue_status_history AFTER UPDATE OF status ON issues
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION record_issue_status_change();

-- Backfill what can be derived: an issue with a recorded transition has been in its current
-- status since the last one. Issues never transitioned need no row (their history is their
-- current status since creation). The owner may lack BYPASSRLS, so row-level security is
-- lifted on the tables read and written here for this transaction (as 00063).
ALTER TABLE issues NO FORCE ROW LEVEL SECURITY;
ALTER TABLE issue_activity NO FORCE ROW LEVEL SECURITY;
ALTER TABLE issue_status_changes NO FORCE ROW LEVEL SECURITY;
INSERT INTO issue_status_changes (workspace_id, issue_id, from_status, to_status, version, changed_at)
SELECT i.workspace_id, i.id, NULL, i.status, a.version, a.occurred_at
FROM issues i CROSS JOIN LATERAL (
  SELECT a.version, a.occurred_at FROM issue_activity a
  WHERE (a.workspace_id, a.issue_id) = (i.workspace_id, i.id) AND a.kind = 'issue.transitioned'
  ORDER BY a.occurred_at DESC, a.id DESC LIMIT 1
) a;
ALTER TABLE issues FORCE ROW LEVEL SECURITY;
ALTER TABLE issue_activity FORCE ROW LEVEL SECURITY;
ALTER TABLE issue_status_changes FORCE ROW LEVEL SECURITY;

-- +goose Down
DROP TRIGGER issue_status_history ON issues;
DROP FUNCTION record_issue_status_change();
DROP TABLE issue_status_changes;
ALTER TABLE workflows DROP COLUMN open_transitions;

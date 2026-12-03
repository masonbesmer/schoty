-- +goose Up
-- The project an issue was in when its event happened (ADR 0033). Replay checks it as
-- well as the issue's current project, so after a move a reader of the new project does
-- not receive metadata from the project the issue left. Older events keep NULL and are
-- checked against the current project only. A trigger fills it, so every writer of issue
-- events records it (after a move, the new project).
ALTER TABLE outbox_events ADD COLUMN project_id uuid;

-- +goose StatementBegin
CREATE FUNCTION outbox_event_project() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.resource_type = 'issue' THEN
    SELECT i.project_id INTO NEW.project_id FROM issues i WHERE i.org_id = NEW.org_id AND i.id = NEW.resource_id;
  END IF;
  RETURN NEW;
END $$;
-- +goose StatementEnd
CREATE TRIGGER outbox_event_project BEFORE INSERT ON outbox_events
  FOR EACH ROW EXECUTE FUNCTION outbox_event_project();

-- +goose Down
DROP TRIGGER outbox_event_project ON outbox_events;
DROP FUNCTION outbox_event_project();
ALTER TABLE outbox_events DROP COLUMN project_id;

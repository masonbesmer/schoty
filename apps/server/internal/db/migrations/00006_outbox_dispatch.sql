-- +goose Up
DROP INDEX outbox_events_org_seq_idx;
ALTER TABLE outbox_events ADD CONSTRAINT outbox_events_org_seq_key UNIQUE (org_id, seq);

CREATE TABLE outbox_dispatches (
  org_id        uuid NOT NULL,
  event_seq     bigint NOT NULL,
  position      bigint NOT NULL GENERATED ALWAYS AS IDENTITY,
  dispatched_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (org_id, event_seq),
  UNIQUE (org_id, position),
  FOREIGN KEY (org_id, event_seq) REFERENCES outbox_events (org_id, seq) ON DELETE CASCADE
);

-- Existing outbox rows were committed before jobs were wired into writes. The
-- migrator stages them in original order. FORCE is restored in this transaction
-- under the table lock, including for installations with a non-superuser owner.
ALTER TABLE outbox_events NO FORCE ROW LEVEL SECURITY;
INSERT INTO outbox_dispatches (org_id, event_seq)
SELECT org_id, seq FROM outbox_events ORDER BY seq;
ALTER TABLE outbox_events FORCE ROW LEVEL SECURITY;

ALTER TABLE outbox_dispatches ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbox_dispatches FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON outbox_dispatches TO schoty_app
  USING (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid);
GRANT SELECT, INSERT ON outbox_dispatches TO schoty_app;
GRANT USAGE ON SEQUENCE outbox_dispatches_position_seq TO schoty_app;

-- +goose Down
DROP TABLE outbox_dispatches;
ALTER TABLE outbox_events DROP CONSTRAINT outbox_events_org_seq_key;
CREATE INDEX outbox_events_org_seq_idx ON outbox_events (org_id, seq);

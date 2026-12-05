-- +goose Up
-- V10-1 (ADR 0069): the backup worker (`schoty backup-worker`, owner role) records when it
-- last ran, so the admin page can tell that nobody is taking queued backups ('-infinity'
-- after a clean stop), and the run it claimed, so a `running` row the app role wrote is
-- not mistaken for it. The app role only reads it.
CREATE TABLE backup_worker (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  seen_at   timestamptz NOT NULL,
  run_id    uuid
);
GRANT SELECT ON backup_worker TO schoty_app;

-- +goose Down
DROP TABLE backup_worker;

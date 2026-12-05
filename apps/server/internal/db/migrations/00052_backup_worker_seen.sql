-- +goose Up
-- V10-1 (ADR 0069): the backup worker (`schoty backup-worker`, owner role) records when it
-- last ran, so the admin page can tell that nobody is taking queued backups. The app role
-- only reads it.
CREATE TABLE backup_worker (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  seen_at   timestamptz NOT NULL
);
GRANT SELECT ON backup_worker TO schoty_app;

-- +goose Down
DROP TABLE backup_worker;

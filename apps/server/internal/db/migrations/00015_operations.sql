-- +goose Up
-- Operations administration (P5-4). Instance-level, not tenant-scoped.

-- Backup schedule and retention set in the admin UI. All NULL means the configured
-- defaults (SCHOTY_BACKUP_SCHEDULE / _KEEP_DAILY / _KEEP_WEEKLY) apply.
ALTER TABLE instance_settings
  ADD COLUMN backup_enabled boolean,
  ADD COLUMN backup_time text CHECK (backup_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  ADD COLUMN backup_keep_daily integer CHECK (backup_keep_daily BETWEEN 1 AND 1000),
  ADD COLUMN backup_keep_weekly integer CHECK (backup_keep_weekly BETWEEN 1 AND 1000),
  ADD CONSTRAINT backup_settings_all_or_none CHECK (
    (backup_enabled IS NULL) = (backup_time IS NULL) AND (backup_time IS NULL) = (backup_keep_daily IS NULL)
    AND (backup_keep_daily IS NULL) = (backup_keep_weekly IS NULL));

CREATE TABLE backup_runs (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  trigger      text NOT NULL CHECK (trigger IN ('scheduled', 'manual')),
  requested_by uuid REFERENCES users (id) ON DELETE SET NULL,
  state        text NOT NULL CHECK (state IN ('queued', 'running', 'succeeded', 'failed', 'interrupted')),
  archive      text,
  bytes        bigint,
  tables       integer,
  attachments  integer,
  error        text CHECK (length(error) <= 1000),
  created_at   timestamptz NOT NULL DEFAULT now(),
  started_at   timestamptz,
  heartbeat_at timestamptz,
  finished_at  timestamptz
);
-- At most one queued or running backup at a time.
CREATE UNIQUE INDEX backup_runs_one_active ON backup_runs ((true)) WHERE state IN ('queued', 'running');
CREATE INDEX backup_runs_recent ON backup_runs (created_at DESC);
GRANT SELECT, INSERT, UPDATE ON backup_runs TO schoty_app;

-- Attachment bytes counted against each organization's quota, for instance
-- administration and metrics. The app role cannot sum across organizations itself.
-- +goose StatementBegin
CREATE FUNCTION attachment_usage_by_org() RETURNS TABLE (org_id uuid, bytes bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp SET row_security = off AS $$
  SELECT o.id, COALESCE(sum(a.byte_size), 0)::bigint
  FROM organizations o LEFT JOIN issue_attachments a ON a.org_id = o.id AND a.state <> 'deleted'
  GROUP BY o.id
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION attachment_usage_by_org() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION attachment_usage_by_org() TO schoty_app;

-- +goose Down
DROP FUNCTION attachment_usage_by_org();
DROP TABLE backup_runs;
ALTER TABLE instance_settings DROP CONSTRAINT backup_settings_all_or_none,
  DROP COLUMN backup_enabled, DROP COLUMN backup_time, DROP COLUMN backup_keep_daily, DROP COLUMN backup_keep_weekly;

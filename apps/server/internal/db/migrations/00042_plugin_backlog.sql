-- +goose Up
-- V6-7 review F2 (ADR 0053): at most 1,000 unfinished deliveries per install; events
-- beyond that are recorded dropped with a reason, and the install remembers when it last
-- audited a full backlog (at most once an hour).
ALTER TABLE plugin_deliveries ADD COLUMN drop_reason text CHECK (drop_reason IN ('backlog_full'));
ALTER TABLE plugin_installs ADD COLUMN backlog_full_at timestamptz;
CREATE INDEX plugin_deliveries_unfinished ON plugin_deliveries (org_id, install_id) WHERE status IN ('pending', 'retrying');

-- +goose Down
DROP INDEX plugin_deliveries_unfinished;
ALTER TABLE plugin_installs DROP COLUMN backlog_full_at;
ALTER TABLE plugin_deliveries DROP COLUMN drop_reason;

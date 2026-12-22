-- +goose Up
-- ADR 0180 (QA P22-005): a dropped delivery says why, and one that got no answer says what went wrong. Both are
-- codes; addresses and the text of errors stay out of the table.
ALTER TABLE plugin_deliveries DROP CONSTRAINT plugin_deliveries_drop_reason_check;
ALTER TABLE plugin_deliveries ADD CONSTRAINT plugin_deliveries_drop_reason_check
  CHECK (drop_reason IN ('backlog_full', 'endpoint_not_allowed', 'endpoint_refused'));
ALTER TABLE plugin_deliveries ADD COLUMN last_error text
  CHECK (last_error IN ('host_not_found', 'tls', 'timeout', 'unreachable'));

-- Earlier rows get only what their answer proves. The table forces row-level security with a policy only for the
-- app role; lift it for this update (as 00142 does).
ALTER TABLE plugin_deliveries NO FORCE ROW LEVEL SECURITY;
UPDATE plugin_deliveries SET drop_reason = 'endpoint_refused'
WHERE status = 'dropped' AND drop_reason IS NULL AND response_code NOT BETWEEN 200 AND 299 AND response_code <> 429 AND response_code < 500;
ALTER TABLE plugin_deliveries FORCE ROW LEVEL SECURITY;

-- +goose Down
ALTER TABLE plugin_deliveries DROP COLUMN last_error;
ALTER TABLE plugin_deliveries DROP CONSTRAINT plugin_deliveries_drop_reason_check;
ALTER TABLE plugin_deliveries NO FORCE ROW LEVEL SECURITY;
UPDATE plugin_deliveries SET drop_reason = NULL WHERE drop_reason <> 'backlog_full';
ALTER TABLE plugin_deliveries FORCE ROW LEVEL SECURITY;
ALTER TABLE plugin_deliveries ADD CONSTRAINT plugin_deliveries_drop_reason_check CHECK (drop_reason IN ('backlog_full'));

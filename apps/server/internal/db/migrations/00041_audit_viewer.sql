-- +goose Up
-- V6-3 audit log viewer (ADR 0054): keyset pages newest first within one organization, or
-- among instance-level events (org_id IS NULL). RLS on audit_events is unchanged.
CREATE INDEX audit_events_org_page_idx ON audit_events (org_id, occurred_at DESC, id DESC);

-- +goose Down
DROP INDEX audit_events_org_page_idx;

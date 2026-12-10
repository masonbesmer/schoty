-- +goose Up
-- ADR 0080: an agent profile may let the adapter request the provider's auto-merge.
ALTER TABLE agent_profiles ADD COLUMN merge_policy text NOT NULL DEFAULT 'manual' CHECK (merge_policy IN ('manual', 'auto'));

-- +goose Down
ALTER TABLE agent_profiles DROP COLUMN merge_policy;

-- +goose Up
-- Security review fix: a native session inherits the authorizing browser session's
-- recent-auth time instead of starting "fresh".
ALTER TABLE auth_codes ADD COLUMN recent_auth_at timestamptz NOT NULL DEFAULT 'epoch';

-- +goose Down
ALTER TABLE auth_codes DROP COLUMN recent_auth_at;

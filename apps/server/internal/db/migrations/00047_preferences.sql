-- +goose Up
-- V7-5 account preferences (ADR 0059). One row per user once a preference is set; no row
-- means the defaults. User-level like the identity tables (00002): no organization, no
-- row-level security, removed with the user. Backups include it as every table.
CREATE TABLE user_preferences (
  user_id    uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  accent     text NOT NULL DEFAULT 'blue'
    CHECK (accent IN ('blue', 'purple', 'pink', 'red', 'orange', 'green', 'teal', 'graphite')),
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE ON user_preferences TO schoty_app;

-- +goose Down
DROP TABLE user_preferences;

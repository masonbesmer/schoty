-- +goose Up
-- ADR 0111: what an issue edit changed. An issue.updated activity entry lists the changed
-- fields as a JSON array of {"field": name, "to": value}, with a value only where it is an
-- identifier, a priority or a date (never title, description or other content). NULL on
-- entries written before this migration and on every other kind.
ALTER TABLE issue_activity
  ADD COLUMN changes jsonb CHECK (changes IS NULL OR jsonb_typeof(changes) = 'array' AND pg_column_size(changes) <= 2048);

-- +goose Down
ALTER TABLE issue_activity DROP COLUMN changes;

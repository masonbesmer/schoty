-- +goose Up
-- How a saved view is shown (V2-7): board or list, list grouping and visible columns.
-- Clients group the view's sorted results; the server validates and stores the setting.
ALTER TABLE saved_views ADD COLUMN display jsonb NOT NULL
  DEFAULT '{"layout":"board","grouping":"none","columns":[]}'
  CHECK (jsonb_typeof(display) = 'object');

-- +goose Down
ALTER TABLE saved_views DROP COLUMN display;

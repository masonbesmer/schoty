-- +goose Up
-- ADR 0176: a card's milestone and its count of child issues became choices. Until now every card showed them,
-- so a view that stored its own list of card fields gets both added and its cards stay as they were. A view
-- without a list shows everything and needs nothing. saved_views forces row-level security with a policy only
-- for the app role; lift it for this update (as 00066 does). The version stays: nobody edited the view.
ALTER TABLE saved_views NO FORCE ROW LEVEL SECURITY;
UPDATE saved_views SET display = jsonb_set(display, '{cardFields}',
  (display->'cardFields') - 'milestone' - 'children' || '["milestone", "children"]'::jsonb)
WHERE jsonb_typeof(display->'cardFields') = 'array';
ALTER TABLE saved_views FORCE ROW LEVEL SECURITY;

-- +goose Down
-- The earlier contract does not know these two values.
ALTER TABLE saved_views NO FORCE ROW LEVEL SECURITY;
UPDATE saved_views SET display = jsonb_set(display, '{cardFields}', (display->'cardFields') - 'milestone' - 'children')
WHERE jsonb_typeof(display->'cardFields') = 'array';
ALTER TABLE saved_views FORCE ROW LEVEL SECURITY;

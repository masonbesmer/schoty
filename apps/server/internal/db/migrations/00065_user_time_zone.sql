-- +goose Up
-- Per-account display time zone (ADR 0095). NULL means "use the device's system time zone";
-- otherwise an IANA name the server validated (time.LoadLocation). Timestamps stay timestamptz
-- (UTC instants); only clients use this to display them.
ALTER TABLE user_preferences
  ADD COLUMN time_zone text CHECK (time_zone IS NULL OR length(time_zone) BETWEEN 1 AND 64);

-- +goose Down
ALTER TABLE user_preferences DROP COLUMN time_zone;

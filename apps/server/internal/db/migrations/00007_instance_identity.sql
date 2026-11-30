-- +goose Up
ALTER TABLE instance_settings ADD COLUMN instance_id uuid NOT NULL DEFAULT uuidv7();

-- +goose Down
ALTER TABLE instance_settings DROP COLUMN instance_id;

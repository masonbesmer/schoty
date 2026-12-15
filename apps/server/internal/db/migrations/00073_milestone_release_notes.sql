-- +goose Up
-- ADR 0106: an optional release-notes introduction per milestone (QA A17-8), Markdown written by the project's
-- administrators and placed at the top of the generated release notes. Existing milestones get an empty one.
ALTER TABLE milestones
  ADD COLUMN release_notes text NOT NULL DEFAULT '' CHECK (length(release_notes) <= 10000);

-- +goose Down
ALTER TABLE milestones DROP COLUMN release_notes;

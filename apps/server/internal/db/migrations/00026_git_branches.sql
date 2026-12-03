-- +goose Up
-- Opt-in branch creation (V3-3, ADR 0041).
ALTER TABLE git_connections
  ADD COLUMN branch_creation boolean NOT NULL DEFAULT false,
  ADD COLUMN branch_template text NOT NULL DEFAULT '{key}-{title}'
    CHECK (length(branch_template) BETWEEN 1 AND 100 AND position('{key}' IN branch_template) > 0);
ALTER TABLE git_links DROP CONSTRAINT git_links_kind_check;
ALTER TABLE git_links ADD CONSTRAINT git_links_kind_check CHECK (kind IN ('pull_request', 'commit', 'branch'));
ALTER TABLE git_links DROP CONSTRAINT git_links_remote_id_check;
ALTER TABLE git_links ADD CONSTRAINT git_links_remote_id_check CHECK (
  CASE kind WHEN 'branch' THEN remote_id ~ '^[A-Za-z0-9._/-]{1,100}$' ELSE remote_id ~ '^([1-9][0-9]{0,9}|[0-9a-f]{40})$' END);

-- +goose Down
DELETE FROM git_links WHERE kind = 'branch';
ALTER TABLE git_links DROP CONSTRAINT git_links_remote_id_check;
ALTER TABLE git_links ADD CONSTRAINT git_links_remote_id_check CHECK (remote_id ~ '^([1-9][0-9]{0,9}|[0-9a-f]{40})$');
ALTER TABLE git_links DROP CONSTRAINT git_links_kind_check;
ALTER TABLE git_links ADD CONSTRAINT git_links_kind_check CHECK (kind IN ('pull_request', 'commit'));
ALTER TABLE git_connections DROP COLUMN branch_template, DROP COLUMN branch_creation;

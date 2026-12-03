-- +goose Up
-- GitLab connections (V3-1, ADR 0039). App connections stay GitHub-only.
ALTER TABLE git_connections ADD COLUMN provider text NOT NULL DEFAULT 'github' CHECK (provider IN ('github', 'gitlab'));
ALTER TABLE git_connections ADD CONSTRAINT git_connections_app_is_github CHECK (kind = 'pat' OR provider = 'github');

-- +goose Down
ALTER TABLE git_connections DROP CONSTRAINT git_connections_app_is_github;
ALTER TABLE git_connections DROP COLUMN provider;

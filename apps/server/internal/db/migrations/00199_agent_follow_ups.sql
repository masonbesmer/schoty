-- +goose Up
-- ADR 0199: a run that goes on with the pull request of an earlier run of the issue, with what the person asked for, and
-- a run whose agent stays with its pull request until CI passes.
ALTER TABLE agent_runs
  ADD COLUMN follow_up_of uuid,
  ADD COLUMN follow_ci boolean NOT NULL DEFAULT false,
  ADD COLUMN instructions text CHECK (length(instructions) BETWEEN 1 AND 8000),
  ADD CONSTRAINT agent_runs_follow_up_fkey FOREIGN KEY (workspace_id, follow_up_of) REFERENCES agent_runs (workspace_id, id) ON DELETE SET NULL (follow_up_of);
CREATE INDEX agent_runs_follow_up ON agent_runs (workspace_id, follow_up_of) WHERE follow_up_of IS NOT NULL;

-- +goose Down
ALTER TABLE agent_runs DROP COLUMN follow_up_of, DROP COLUMN instructions, DROP COLUMN follow_ci;

-- +goose Up
-- V4-3 review fixes (ADR 0046).
-- Estimates, token counts and costs are capped at 10^12 so spend sums cannot overflow.
ALTER TABLE agent_runs ADD CONSTRAINT agent_runs_estimate_cap CHECK (estimate_minor <= 1000000000000 AND estimate_tokens <= 1000000000000);
ALTER TABLE agent_run_usage ADD CONSTRAINT agent_run_usage_cap
  CHECK (input_tokens <= 1000000000000 AND output_tokens <= 1000000000000 AND cost_minor <= 1000000000000);

-- Moving an issue moves its runs' approvals with it (runs are authorized by the project
-- they are stored in); the payload and its hash stay immutable.
GRANT UPDATE (project_id) ON agent_approvals TO schoty_app;

-- +goose Down
REVOKE UPDATE (project_id) ON agent_approvals FROM schoty_app;
ALTER TABLE agent_run_usage DROP CONSTRAINT agent_run_usage_cap;
ALTER TABLE agent_runs DROP CONSTRAINT agent_runs_estimate_cap;

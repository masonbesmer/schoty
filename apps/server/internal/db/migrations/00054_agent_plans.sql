-- +goose Up
-- AP-1 (ADR 0078): a person approves an agent's plan (kind 'plan', the gate of the stages
-- that need the plan stage), and an agent asks to use a tool outside its plan ('permission').
-- Both name a stage, like stage approvals and questions.
ALTER TABLE agent_approvals DROP CONSTRAINT agent_approvals_kind_check;
ALTER TABLE agent_approvals ADD CONSTRAINT agent_approvals_kind_check CHECK (kind IN ('start', 'stage', 'merge', 'custom', 'question', 'plan', 'permission'));
ALTER TABLE agent_approvals DROP CONSTRAINT agent_approvals_stage_check;
ALTER TABLE agent_approvals ADD CONSTRAINT agent_approvals_stage_check CHECK ((kind IN ('stage', 'question', 'plan', 'permission')) = (stage_id IS NOT NULL));

-- +goose Down
DELETE FROM agent_approvals WHERE kind IN ('plan', 'permission');
ALTER TABLE agent_approvals DROP CONSTRAINT agent_approvals_stage_check;
ALTER TABLE agent_approvals ADD CONSTRAINT agent_approvals_stage_check CHECK ((kind IN ('stage', 'question')) = (stage_id IS NOT NULL));
ALTER TABLE agent_approvals DROP CONSTRAINT agent_approvals_kind_check;
ALTER TABLE agent_approvals ADD CONSTRAINT agent_approvals_kind_check CHECK (kind IN ('start', 'stage', 'merge', 'custom', 'question'));

-- +goose Up
-- AQ-1 (ADR 0077): an agent asks a question as an approval of kind 'question'; approving it
-- carries the person's answer, which becomes part of the immutable decision.
ALTER TABLE agent_approvals DROP CONSTRAINT agent_approvals_kind_check;
ALTER TABLE agent_approvals ADD CONSTRAINT agent_approvals_kind_check CHECK (kind IN ('start', 'stage', 'merge', 'custom', 'question'));
-- A question names the stage that asks it, like a stage approval.
ALTER TABLE agent_approvals DROP CONSTRAINT agent_approvals_check;
ALTER TABLE agent_approvals ADD CONSTRAINT agent_approvals_stage_check CHECK ((kind IN ('stage', 'question')) = (stage_id IS NOT NULL));
ALTER TABLE agent_approvals ADD COLUMN answer text CHECK (length(answer) BETWEEN 1 AND 8000);
ALTER TABLE agent_approvals ADD CONSTRAINT agent_approvals_answer_question CHECK (answer IS NULL OR (kind = 'question' AND state = 'approved'));
GRANT UPDATE (answer) ON agent_approvals TO schoty_app;

-- +goose Down
REVOKE UPDATE (answer) ON agent_approvals FROM schoty_app;
ALTER TABLE agent_approvals DROP CONSTRAINT agent_approvals_answer_question;
ALTER TABLE agent_approvals DROP COLUMN answer;
DELETE FROM agent_approvals WHERE kind = 'question';
ALTER TABLE agent_approvals DROP CONSTRAINT agent_approvals_stage_check;
ALTER TABLE agent_approvals ADD CONSTRAINT agent_approvals_check CHECK ((kind = 'stage') = (stage_id IS NOT NULL));
ALTER TABLE agent_approvals DROP CONSTRAINT agent_approvals_kind_check;
ALTER TABLE agent_approvals ADD CONSTRAINT agent_approvals_kind_check CHECK (kind IN ('start', 'stage', 'merge', 'custom'));

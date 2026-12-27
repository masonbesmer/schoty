-- +goose Up
-- ADR 0205: a person may ask for changes to a plan instead of approving or rejecting it. The agent says with the request
-- that it can revise the plan; answer then holds what should change.
ALTER TABLE agent_approvals
  ADD COLUMN revisable boolean NOT NULL DEFAULT false,
  DROP CONSTRAINT agent_approvals_state_check,
  ADD CONSTRAINT agent_approvals_state_check CHECK (state IN ('pending', 'approved', 'rejected', 'expired', 'canceled', 'changes_requested')),
  DROP CONSTRAINT agent_approvals_answer_question,
  ADD CONSTRAINT agent_approvals_answer_decided CHECK (answer IS NULL OR (kind = 'question' AND state = 'approved') OR state = 'changes_requested'),
  ADD CONSTRAINT agent_approvals_revisable_check CHECK (NOT revisable OR kind = 'plan'),
  ADD CONSTRAINT agent_approvals_changes_check CHECK (state <> 'changes_requested' OR (revisable AND answer IS NOT NULL));

-- +goose Down
UPDATE agent_approvals SET state = 'canceled', answer = NULL WHERE state = 'changes_requested';
ALTER TABLE agent_approvals
  DROP CONSTRAINT agent_approvals_changes_check,
  DROP CONSTRAINT agent_approvals_revisable_check,
  DROP CONSTRAINT agent_approvals_answer_decided,
  ADD CONSTRAINT agent_approvals_answer_question CHECK (answer IS NULL OR (kind = 'question' AND state = 'approved')),
  DROP CONSTRAINT agent_approvals_state_check,
  ADD CONSTRAINT agent_approvals_state_check CHECK (state IN ('pending', 'approved', 'rejected', 'expired', 'canceled')),
  DROP COLUMN revisable;

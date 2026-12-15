-- +goose Up
-- ADR 0131 (QA A10-1, A10-2): a webhook step records the River job that claimed it, so another job
-- of the same run (a delay schedules its own) neither sends it too nor counts its attempts; and a
-- step a finished run no longer waits on (a delay or a webhook retry) is shown as canceled.
ALTER TABLE automation_steps ADD COLUMN job_id bigint;
ALTER TABLE automation_steps DROP CONSTRAINT IF EXISTS automation_steps_status_check;
ALTER TABLE automation_steps ADD CONSTRAINT automation_steps_status_check
  CHECK (status IN ('succeeded', 'failed', 'waiting', 'canceled'));

-- +goose Down
-- A canceled step belongs to a finished run that never resumes it; it reads as failed.
UPDATE automation_steps SET status = 'failed' WHERE status = 'canceled';
ALTER TABLE automation_steps DROP CONSTRAINT IF EXISTS automation_steps_status_check;
ALTER TABLE automation_steps ADD CONSTRAINT automation_steps_status_check
  CHECK (status IN ('succeeded', 'failed', 'waiting'));
ALTER TABLE automation_steps DROP COLUMN job_id;

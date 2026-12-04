-- +goose Up
-- V7-8 security review (ADR 0057): automation rules and recurrences whose owner the
-- organization's two-factor policy refuses stop with reason 'owner_two_factor'.
ALTER TABLE automation_rules DROP CONSTRAINT automation_rules_disabled_reason_check;
ALTER TABLE automation_rules ADD CONSTRAINT automation_rules_disabled_reason_check
  CHECK (disabled_reason IN ('manual', 'owner_lost_access', 'invalid', 'run_as_lost_access', 'owner_two_factor'));
ALTER TABLE recurrence_rules DROP CONSTRAINT recurrence_rules_pause_reason_check;
ALTER TABLE recurrence_rules ADD CONSTRAINT recurrence_rules_pause_reason_check
  CHECK (pause_reason IN ('manual', 'owner_lost_access', 'template_invalid', 'owner_two_factor'));

-- +goose Down
UPDATE automation_rules SET disabled_reason = 'owner_lost_access' WHERE disabled_reason = 'owner_two_factor';
ALTER TABLE automation_rules DROP CONSTRAINT automation_rules_disabled_reason_check;
ALTER TABLE automation_rules ADD CONSTRAINT automation_rules_disabled_reason_check
  CHECK (disabled_reason IN ('manual', 'owner_lost_access', 'invalid', 'run_as_lost_access'));
UPDATE recurrence_rules SET pause_reason = 'owner_lost_access' WHERE pause_reason = 'owner_two_factor';
ALTER TABLE recurrence_rules DROP CONSTRAINT recurrence_rules_pause_reason_check;
ALTER TABLE recurrence_rules ADD CONSTRAINT recurrence_rules_pause_reason_check
  CHECK (pause_reason IN ('manual', 'owner_lost_access', 'template_invalid'));

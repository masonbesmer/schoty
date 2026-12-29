-- +goose Up
-- ADR 0212: a person snoozes a notification until a time, or archives it (Done). Both are the recipient's own and leave the
-- inbox; a snooze ends by time alone (the reads compare it with the clock), so no job runs when it does. A snooze that ends
-- after the notification was last read makes it unread again.
ALTER TABLE notifications
  ADD COLUMN snoozed_until timestamptz,
  ADD COLUMN archived_at timestamptz,
  ADD CONSTRAINT notifications_snoozed_or_archived CHECK (snoozed_until IS NULL OR archived_at IS NULL);
-- The unread count's second branch (a snooze that has ended) and the Snoozed list; the Archived list.
CREATE INDEX notifications_snoozed ON notifications (workspace_id, recipient_id, snoozed_until) WHERE in_app AND snoozed_until IS NOT NULL;
CREATE INDEX notifications_archived ON notifications (workspace_id, recipient_id, id DESC) WHERE in_app AND archived_at IS NOT NULL;

-- +goose Down
DROP INDEX notifications_archived;
DROP INDEX notifications_snoozed;
ALTER TABLE notifications DROP CONSTRAINT notifications_snoozed_or_archived, DROP COLUMN archived_at, DROP COLUMN snoozed_until;

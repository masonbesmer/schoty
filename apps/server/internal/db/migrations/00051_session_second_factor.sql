-- +goose Up
-- V9-5a (ADR 0066, finding ID-1): the organization two-factor policy counts how a session
-- signed in, not only what the account has enrolled. A session (and the native session
-- minted from it through an authorization code) has second_factor when it was opened with a
-- passkey or completed TOTP or a recovery code; enrolling the account's first factor in the
-- session also sets it.
ALTER TABLE sessions ADD COLUMN second_factor boolean NOT NULL DEFAULT false;
ALTER TABLE auth_codes ADD COLUMN second_factor boolean NOT NULL DEFAULT false;

-- Backfill only what is provable: passkey sign-ins (user verification required) and
-- sessions whose second-factor step is recorded in the audit trail. Everything else, native
-- sessions from a password sign-in included, starts false and must sign in again where the
-- policy applies. audit_events forces row-level security with a policy only for the app
-- role; lift it for this read so a non-superuser owner sees the rows (as 00006 does).
ALTER TABLE audit_events NO FORCE ROW LEVEL SECURITY;
UPDATE sessions SET second_factor = true
WHERE revoked_at IS NULL AND (auth_method = 'passkey' OR (id::text, user_id) IN (
  SELECT target_id, actor_user_id FROM audit_events WHERE action = 'mfa.verified' AND target_type = 'session'));
ALTER TABLE audit_events FORCE ROW LEVEL SECURITY;

-- +goose Down
ALTER TABLE auth_codes DROP COLUMN second_factor;
ALTER TABLE sessions DROP COLUMN second_factor;

-- +goose Up
-- ADR 0127 (QA A13-1): a session that finished its second step before migration 00085 still says
-- "password" in Account > Sessions. The mfa.verified audit row written at that moment names the
-- session and the step used (totp or recovery_code) ever since TOTP sign-in existed, so take the
-- method from it, as 00051 took second_factor from the same rows. A session without such a row keeps
-- "password": one that turned on its first factor while signed in (that is how it signed in), one
-- whose row is gone, and a native session minted from a browser session. audit_events forces
-- row-level security with a policy only for the app role; lift it for this read (as 00051 does).
ALTER TABLE audit_events NO FORCE ROW LEVEL SECURITY;
UPDATE sessions s SET auth_method = a.details->>'method'
FROM audit_events a
WHERE s.auth_method = 'password' AND s.second_factor AND s.revoked_at IS NULL AND s.absolute_expires_at > now()
  AND a.action = 'mfa.verified' AND a.target_type = 'session' AND a.target_id = s.id::text AND a.actor_user_id = s.user_id
  AND a.details->>'method' IN ('totp', 'recovery_code');
ALTER TABLE audit_events FORCE ROW LEVEL SECURITY;

-- +goose Down
-- 00085's Down turns these sessions back into password sessions; nothing to undo here.
SELECT 1;

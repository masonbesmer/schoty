-- +goose Up
-- ADR 0120 (QA A02-9): a browser session records how its second step was completed, so Account >
-- Sessions can name it. CompleteMFA now sets auth_method to totp or recovery_code, as the web
-- already labels them; the CHECK allowed neither.
ALTER TABLE sessions DROP CONSTRAINT IF EXISTS sessions_auth_method_check;
ALTER TABLE sessions ADD CONSTRAINT sessions_auth_method_check
  CHECK (auth_method IN ('password', 'passkey', 'oidc', 'setup', 'invite', 'totp', 'recovery_code'));

-- +goose Down
-- Back to how the session was opened.
UPDATE sessions SET auth_method = 'password' WHERE auth_method IN ('totp', 'recovery_code');
ALTER TABLE sessions DROP CONSTRAINT IF EXISTS sessions_auth_method_check;
ALTER TABLE sessions ADD CONSTRAINT sessions_auth_method_check
  CHECK (auth_method IN ('password', 'passkey', 'oidc', 'setup', 'invite'));

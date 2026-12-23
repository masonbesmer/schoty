-- name: InstanceSetupCompleted :one
SELECT (setup_completed_at IS NOT NULL)::boolean AS completed FROM instance_settings FOR UPDATE;

-- name: MarkSetupCompleted :exec
UPDATE instance_settings SET setup_completed_at = now() WHERE setup_completed_at IS NULL;

-- name: InsertSetupToken :exec
INSERT INTO setup_tokens (token_hash, expires_at) VALUES ($1, $2);

-- name: ConsumeSetupToken :one
DELETE FROM setup_tokens WHERE token_hash = $1 AND expires_at > now() RETURNING token_hash;

-- name: DeleteAllSetupTokens :exec
DELETE FROM setup_tokens;

-- name: InsertUser :one
INSERT INTO users (email, email_normalized, display_name, is_instance_admin, webauthn_handle)
VALUES ($1, $2, $3, $4, $5) RETURNING *;

-- name: GetUser :one
SELECT * FROM users WHERE id = $1;

-- name: GetUserByEmail :one
SELECT * FROM users WHERE email_normalized = $1;

-- name: GetUserByWebAuthnHandle :one
SELECT * FROM users WHERE webauthn_handle = $1;

-- name: UpsertPassword :exec
INSERT INTO password_credentials (user_id, hash) VALUES ($1, $2)
ON CONFLICT (user_id) DO UPDATE SET hash = EXCLUDED.hash, updated_at = now();

-- name: GetPasswordHash :one
SELECT hash FROM password_credentials WHERE user_id = $1;

-- name: InsertSession :one
INSERT INTO sessions (user_id, kind, secret_hash, mfa_pending, auth_method, client_label, idle_expires_at, absolute_expires_at, second_factor)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *;

-- name: GetActiveSessionBySecret :one
SELECT s.*, u.status AS user_status FROM sessions s JOIN users u ON u.id = s.user_id
WHERE s.secret_hash = $1 AND s.revoked_at IS NULL AND s.idle_expires_at > now() AND s.absolute_expires_at > now();

-- name: TouchSession :exec
UPDATE sessions SET last_seen_at = now(), idle_expires_at = LEAST(@idle_expires_at::timestamptz, absolute_expires_at)
WHERE id = $1 AND revoked_at IS NULL;

-- name: CompleteMFA :execrows
-- Elevates an MFA-pending session: new secret (anti-fixation), full lifetime, second factor.
-- auth_method becomes the second step used (totp or recovery_code, ADR 0120).
UPDATE sessions SET mfa_pending = false, second_factor = true, auth_method = @auth_method, recent_auth_at = now(), secret_hash = @new_secret_hash,
  idle_expires_at = @idle_expires_at, absolute_expires_at = @absolute_expires_at
WHERE id = @id AND mfa_pending AND revoked_at IS NULL;

-- name: MarkSessionSecondFactor :exec
-- The session proved a factor the account had none of before (first enrollment, ADR 0066).
UPDATE sessions SET second_factor = true WHERE id = $1 AND revoked_at IS NULL;

-- name: HasSecondFactor :one
-- A confirmed TOTP factor or a passkey (migration 00045).
SELECT two_factor_compliant(@user_id::uuid)::boolean AS enrolled;

-- name: MarkRecentAuth :exec
UPDATE sessions SET recent_auth_at = now() WHERE id = $1 AND revoked_at IS NULL;

-- name: RevokeSession :execrows
UPDATE sessions SET revoked_at = now() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL;

-- name: RevokeAllUserSessions :exec
UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL;

-- name: DeleteUserPasswordResets :exec
DELETE FROM password_resets WHERE user_id = $1;

-- name: DeleteUserAuthCodes :exec
DELETE FROM auth_codes WHERE user_id = $1;

-- name: ListUserSessions :many
SELECT id, kind, auth_method, client_label, created_at, last_seen_at, absolute_expires_at
FROM sessions WHERE user_id = $1 AND revoked_at IS NULL AND NOT mfa_pending AND absolute_expires_at > now() AND idle_expires_at > now()
ORDER BY last_seen_at DESC LIMIT 100;

-- name: InsertAudit :exec
INSERT INTO audit_events (actor_user_id, workspace_id, action, target_type, target_id, client_ip, request_id, details)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8);

-- name: InsertInvite :one
INSERT INTO invites (token_hash, email_normalized, created_by, expires_at) VALUES ($1, $2, $3, $4) RETURNING *;

-- name: ListOpenInvites :many
-- An invitation whose email already has an account cannot be redeemed (email_taken), so it is not offered as open (A03-16).
SELECT * FROM invites WHERE redeemed_at IS NULL AND revoked_at IS NULL AND expires_at > now()
  AND NOT EXISTS (SELECT 1 FROM users u WHERE u.email_normalized = invites.email_normalized)
  AND (sqlc.narg(before_id)::uuid IS NULL OR id < sqlc.narg(before_id))
ORDER BY id DESC LIMIT sqlc.arg(page_size);

-- name: HasOpenInvite :one
SELECT EXISTS (SELECT 1 FROM invites WHERE email_normalized = $1 AND redeemed_at IS NULL AND revoked_at IS NULL AND expires_at > now())::boolean;

-- name: LockInviteEmail :exec
-- Serializes concurrent invitations for one address until the transaction ends.
SELECT pg_advisory_xact_lock(hashtextextended('instance_invite:' || @email_normalized::text, 0));

-- name: RevokeInvite :execrows
UPDATE invites SET revoked_at = now() WHERE id = $1 AND redeemed_at IS NULL AND revoked_at IS NULL;

-- name: ClaimInvite :one
UPDATE invites SET redeemed_at = now() WHERE token_hash = $1 AND redeemed_at IS NULL AND revoked_at IS NULL AND expires_at > now() RETURNING *;

-- name: SetInviteUser :exec
UPDATE invites SET redeemed_user_id = $2 WHERE id = $1;

-- name: InsertPasswordReset :exec
INSERT INTO password_resets (token_hash, user_id, created_by, expires_at) VALUES ($1, $2, $3, $4);

-- name: ClaimPasswordReset :one
UPDATE password_resets SET used_at = now() WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now() RETURNING user_id;

-- name: UpsertPendingTOTP :exec
INSERT INTO totp_factors (user_id, secret_enc) VALUES ($1, $2)
ON CONFLICT (user_id) DO UPDATE SET secret_enc = EXCLUDED.secret_enc, confirmed_at = NULL, last_used_step = 0
WHERE totp_factors.confirmed_at IS NULL;

-- name: GetTOTPForUpdate :one
SELECT * FROM totp_factors WHERE user_id = $1 FOR UPDATE;

-- name: ConfirmTOTP :exec
UPDATE totp_factors SET confirmed_at = now(), last_used_step = $2 WHERE user_id = $1;

-- name: SetTOTPStep :exec
UPDATE totp_factors SET last_used_step = $2 WHERE user_id = $1;

-- name: DeleteTOTP :exec
DELETE FROM totp_factors WHERE user_id = $1;

-- name: DeleteRecoveryCodes :exec
DELETE FROM recovery_codes WHERE user_id = $1;

-- name: InsertRecoveryCode :exec
INSERT INTO recovery_codes (user_id, code_hash) VALUES ($1, $2);

-- name: UseRecoveryCode :execrows
UPDATE recovery_codes SET used_at = now() WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL;

-- name: InsertCeremony :exec
INSERT INTO auth_ceremonies (id_hash, kind, user_id, data, expires_at) VALUES ($1, $2, $3, $4, $5);

-- name: TakeCeremony :one
DELETE FROM auth_ceremonies WHERE id_hash = $1 AND kind = $2 AND expires_at > now() RETURNING user_id, data;

-- name: DeleteExpiredCeremonies :exec
DELETE FROM auth_ceremonies WHERE expires_at <= now();

-- name: InsertPasskey :exec
INSERT INTO passkey_credentials (credential_id, user_id, name, credential) VALUES ($1, $2, $3, $4);

-- name: ListPasskeys :many
SELECT credential_id, user_id, name, credential, created_at, last_used_at FROM passkey_credentials WHERE user_id = $1 ORDER BY created_at;

-- name: UpdatePasskeyUse :exec
UPDATE passkey_credentials SET credential = $2, last_used_at = now() WHERE credential_id = $1;

-- name: DeletePasskey :execrows
DELETE FROM passkey_credentials WHERE credential_id = $1 AND user_id = $2;

-- name: InsertAuthCode :exec
INSERT INTO auth_codes (code_hash, user_id, client_id, redirect_uri, code_challenge, auth_method, expires_at, recent_auth_at, second_factor)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9);

-- name: SetSessionRecentAuth :exec
UPDATE sessions SET recent_auth_at = $2 WHERE id = $1;

-- name: TakeAuthCode :one
DELETE FROM auth_codes WHERE code_hash = $1 RETURNING *;

-- name: InsertAccessToken :exec
INSERT INTO native_access_tokens (token_hash, session_id, expires_at) VALUES ($1, $2, $3);

-- name: InsertRefreshToken :exec
INSERT INTO native_refresh_tokens (token_hash, session_id, expires_at) VALUES ($1, $2, $3);

-- name: GetRefreshForUpdate :one
SELECT r.session_id, r.used_at, r.expires_at, s.user_id, s.revoked_at, s.absolute_expires_at, u.status AS user_status
FROM native_refresh_tokens r JOIN sessions s ON s.id = r.session_id JOIN users u ON u.id = s.user_id
WHERE r.token_hash = $1 FOR UPDATE OF r;

-- name: MarkRefreshUsed :exec
UPDATE native_refresh_tokens SET used_at = now() WHERE token_hash = $1;

-- name: RevokeSessionByID :exec
UPDATE sessions SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL;

-- name: ExtendNativeSession :exec
UPDATE sessions SET last_seen_at = now(), idle_expires_at = LEAST(@idle_expires_at::timestamptz, absolute_expires_at) WHERE id = @id;

-- name: GetActiveAccessToken :one
SELECT s.id AS session_id, s.user_id, s.recent_auth_at, s.second_factor, a.expires_at AS access_expires_at
FROM native_access_tokens a JOIN sessions s ON s.id = a.session_id JOIN users u ON u.id = s.user_id
WHERE a.token_hash = $1 AND a.expires_at > now() AND s.revoked_at IS NULL AND s.absolute_expires_at > now()
  AND s.idle_expires_at > now() AND u.status = 'active';

-- name: DeleteExpiredNativeTokens :exec
DELETE FROM native_access_tokens WHERE expires_at <= now();

-- name: GetOIDCIdentity :one
SELECT i.user_id, u.status FROM oidc_identities i JOIN users u ON u.id = i.user_id WHERE i.issuer = $1 AND i.subject = $2;

-- name: GetUserOIDCIdentity :one
SELECT issuer, created_at FROM oidc_identities WHERE user_id = $1;

-- name: DeleteUserOIDCIdentities :execrows
DELETE FROM oidc_identities WHERE user_id = $1;

-- name: InsertOIDCIdentity :exec
INSERT INTO oidc_identities (issuer, subject, user_id) VALUES ($1, $2, $3);

-- name: GetInstanceIdentity :one
SELECT instance_id FROM instance_settings WHERE singleton;

-- name: RevokeUserAPITokens :one
SELECT revoke_user_api_tokens(@user_id::uuid)::integer AS revoked;

-- name: GetUserPreferences :one
SELECT * FROM user_preferences WHERE user_id = $1;

-- name: UpdateUserPreferences :one
-- A NULL accent keeps the stored one; set_time_zone says whether time_zone (NULL = device zone) is written.
INSERT INTO user_preferences (user_id, accent, time_zone)
VALUES (@user_id, coalesce(sqlc.narg(accent)::text, 'blue'),
  CASE WHEN @set_time_zone::boolean THEN sqlc.narg(time_zone)::text END)
ON CONFLICT (user_id) DO UPDATE SET
  accent = coalesce(sqlc.narg(accent)::text, user_preferences.accent),
  time_zone = CASE WHEN @set_time_zone::boolean THEN sqlc.narg(time_zone)::text ELSE user_preferences.time_zone END,
  updated_at = now()
RETURNING *;

-- name: SetUserInstanceAdmin :exec
UPDATE users SET is_instance_admin = $2 WHERE id = $1;

-- name: CountOtherActiveAdmins :one
SELECT count(*) FROM users WHERE is_instance_admin AND status = 'active' AND kind = 'person' AND id <> $1;

-- name: RevokeOtherUserSessions :exec
UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL;

-- name: AdminListUsers :many
SELECT u.id, u.email, u.display_name, u.status, u.is_instance_admin, u.created_at, (u.import_workspaces IS NOT NULL)::boolean AS import_placeholder,
  EXISTS (SELECT FROM password_credentials p WHERE p.user_id = u.id) AS has_password,
  EXISTS (SELECT FROM oidc_identities o WHERE o.user_id = u.id) AS sso_linked,
  EXISTS (SELECT FROM totp_factors t WHERE t.user_id = u.id AND t.confirmed_at IS NOT NULL) AS totp,
  (SELECT count(*) FROM passkey_credentials k WHERE k.user_id = u.id) AS passkeys
FROM users u
WHERE u.kind = 'person' AND u.id > sqlc.arg(after_id)
ORDER BY u.id LIMIT sqlc.arg(page_size);

-- name: AdminUpdateUser :one
UPDATE users SET display_name = $2, email = $3, email_normalized = $4, status = $5, is_instance_admin = $6, updated_at = now()
WHERE id = $1 AND kind = 'person' RETURNING *;

-- name: DeleteUserPasskeys :exec
DELETE FROM passkey_credentials WHERE user_id = $1;

-- name: ListUpgradeNotices :many
SELECT id, key, created_at FROM upgrade_notices
WHERE user_id = $1 AND dismissed_at IS NULL AND created_at > now() - interval '30 days'
ORDER BY created_at, id;

-- name: DismissUpgradeNotice :execrows
UPDATE upgrade_notices SET dismissed_at = coalesce(dismissed_at, now()) WHERE id = $1 AND user_id = $2;

-- name: CountUnusedRecoveryCodes :one
SELECT count(*)::int AS remaining FROM recovery_codes WHERE user_id = $1 AND used_at IS NULL;

-- name: RenamePasskey :execrows
UPDATE passkey_credentials SET name = $3 WHERE credential_id = $1 AND user_id = $2;

-- name: RevokeMyOtherSessions :execrows
UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL;

-- name: RevokeMyOtherSessionsCounted :one
-- As RevokeMyOtherSessions, also counting the ended sessions Account › Sessions listed: signed in, not
-- pending at the code prompt, not expired (ListUserSessions, ADR 0127).
WITH ended AS (
  UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL
  RETURNING mfa_pending, idle_expires_at, absolute_expires_at
)
SELECT count(*)::bigint AS revoked,
  count(*) FILTER (WHERE NOT mfa_pending AND absolute_expires_at > now() AND idle_expires_at > now())::bigint AS listed
FROM ended;

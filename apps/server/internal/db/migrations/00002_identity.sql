-- +goose Up
-- Identity (P1-2). Global, not tenant-scoped: a user can belong to many organizations.
-- Every secret (session, token, code, invite, reset, recovery code) is stored only as a
-- SHA-256 hash; passwords as Argon2id; TOTP secrets encrypted with the instance master key.

CREATE TABLE instance_settings (
  singleton          boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  setup_completed_at timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now()
);
INSERT INTO instance_settings DEFAULT VALUES;

CREATE TABLE setup_tokens (
  token_hash bytea PRIMARY KEY CHECK (length(token_hash) = 32),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id                 uuid PRIMARY KEY DEFAULT uuidv7(),
  email              text NOT NULL CHECK (length(email) BETWEEN 3 AND 320),
  email_normalized   text NOT NULL UNIQUE,
  display_name       text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 200),
  status             text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  is_instance_admin  boolean NOT NULL DEFAULT false,
  webauthn_handle    bytea NOT NULL UNIQUE CHECK (length(webauthn_handle) = 32),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE password_credentials (
  user_id    uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  hash       text NOT NULL CHECK (hash LIKE '$argon2id$%'),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- One row per signed-in device. Browser sessions authenticate with a cookie secret;
-- native sessions are a refresh-token family plus short-lived access tokens.
CREATE TABLE sessions (
  id                  uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id             uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind                text NOT NULL CHECK (kind IN ('browser', 'native')),
  secret_hash         bytea UNIQUE CHECK (secret_hash IS NULL OR length(secret_hash) = 32),
  mfa_pending         boolean NOT NULL DEFAULT false,
  auth_method         text NOT NULL CHECK (auth_method IN ('password', 'passkey', 'oidc', 'setup', 'invite')),
  client_label        text NOT NULL DEFAULT '' CHECK (length(client_label) <= 200),
  created_at          timestamptz NOT NULL DEFAULT now(),
  last_seen_at        timestamptz NOT NULL DEFAULT now(),
  recent_auth_at      timestamptz NOT NULL DEFAULT now(),
  idle_expires_at     timestamptz NOT NULL,
  absolute_expires_at timestamptz NOT NULL,
  revoked_at          timestamptz,
  CHECK ((kind = 'browser') = (secret_hash IS NOT NULL))
);
CREATE INDEX sessions_user_idx ON sessions (user_id) WHERE revoked_at IS NULL;

CREATE TABLE native_access_tokens (
  token_hash bytea PRIMARY KEY CHECK (length(token_hash) = 32),
  session_id uuid NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX native_access_tokens_session_idx ON native_access_tokens (session_id);

CREATE TABLE native_refresh_tokens (
  token_hash bytea PRIMARY KEY CHECK (length(token_hash) = 32),
  session_id uuid NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  used_at    timestamptz
);
CREATE INDEX native_refresh_tokens_session_idx ON native_refresh_tokens (session_id);

CREATE TABLE auth_codes (
  code_hash      bytea PRIMARY KEY CHECK (length(code_hash) = 32),
  user_id        uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  client_id      text NOT NULL,
  redirect_uri   text NOT NULL,
  code_challenge text NOT NULL CHECK (code_challenge ~ '^[A-Za-z0-9_-]{43}$'),
  auth_method    text NOT NULL,
  expires_at     timestamptz NOT NULL
);

CREATE TABLE totp_factors (
  user_id        uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  secret_enc     bytea NOT NULL,
  confirmed_at   timestamptz,
  last_used_step bigint NOT NULL DEFAULT 0
);

CREATE TABLE recovery_codes (
  user_id   uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  code_hash bytea NOT NULL CHECK (length(code_hash) = 32),
  used_at   timestamptz,
  PRIMARY KEY (user_id, code_hash)
);

CREATE TABLE passkey_credentials (
  credential_id bytea PRIMARY KEY,
  user_id       uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name          text NOT NULL DEFAULT '' CHECK (length(name) <= 100),
  credential    jsonb NOT NULL, -- go-webauthn Credential (public key, flags, sign count, transports)
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz
);
CREATE INDEX passkey_credentials_user_idx ON passkey_credentials (user_id);

-- Short-lived server-side ceremony state (WebAuthn challenges, OIDC state/nonce/verifier).
CREATE TABLE auth_ceremonies (
  id_hash    bytea PRIMARY KEY CHECK (length(id_hash) = 32),
  kind       text NOT NULL CHECK (kind IN ('passkey_register', 'passkey_login', 'oidc')),
  user_id    uuid REFERENCES users (id) ON DELETE CASCADE,
  data       jsonb NOT NULL,
  expires_at timestamptz NOT NULL
);

CREATE TABLE oidc_identities (
  issuer     text NOT NULL,
  subject    text NOT NULL,
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (issuer, subject)
);

CREATE TABLE invites (
  id                uuid PRIMARY KEY DEFAULT uuidv7(),
  token_hash        bytea NOT NULL UNIQUE CHECK (length(token_hash) = 32),
  email_normalized  text NOT NULL,
  created_by        uuid NOT NULL REFERENCES users (id),
  expires_at        timestamptz NOT NULL,
  redeemed_at       timestamptz,
  redeemed_user_id  uuid REFERENCES users (id),
  revoked_at        timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE password_resets (
  token_hash bytea PRIMARY KEY CHECK (length(token_hash) = 32),
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_by uuid NOT NULL REFERENCES users (id),
  expires_at timestamptz NOT NULL,
  used_at    timestamptz
);

-- Security audit: append-only for the app role. Never contains secrets or credentials.
CREATE TABLE audit_events (
  id            uuid PRIMARY KEY DEFAULT uuidv7(),
  occurred_at   timestamptz NOT NULL DEFAULT now(),
  actor_user_id uuid,
  org_id        uuid,
  action        text NOT NULL,
  target_type   text,
  target_id     text,
  client_ip     inet,
  request_id    text,
  details       jsonb NOT NULL DEFAULT '{}' CHECK (pg_column_size(details) <= 4096)
);
CREATE INDEX audit_events_time_idx ON audit_events (occurred_at DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON
  setup_tokens, users, password_credentials, sessions, native_access_tokens, native_refresh_tokens,
  auth_codes, totp_factors, recovery_codes, passkey_credentials, auth_ceremonies, oidc_identities,
  invites, password_resets
  TO schoty_app;
GRANT SELECT, UPDATE ON instance_settings TO schoty_app;
GRANT SELECT, INSERT ON audit_events TO schoty_app;

-- +goose Down
DROP TABLE audit_events, password_resets, invites, oidc_identities, auth_ceremonies, passkey_credentials,
  recovery_codes, totp_factors, auth_codes, native_refresh_tokens, native_access_tokens, sessions,
  password_credentials, users, setup_tokens, instance_settings;

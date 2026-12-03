-- +goose Up
CREATE TABLE org_invites (
  org_id           uuid NOT NULL REFERENCES organizations (id),
  id               uuid NOT NULL DEFAULT uuidv7(),
  token_hash       bytea NOT NULL CHECK (length(token_hash) = 32),
  email_normalized text NOT NULL CHECK (length(email_normalized) BETWEEN 3 AND 320),
  role             text NOT NULL CHECK (role IN ('admin', 'member', 'guest')),
  created_by       uuid NOT NULL REFERENCES users (id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  expires_at       timestamptz NOT NULL,
  redeemed_at      timestamptz,
  redeemed_user_id uuid REFERENCES users (id),
  revoked_at       timestamptz,
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, token_hash),
  CHECK ((redeemed_at IS NULL) = (redeemed_user_id IS NULL)),
  CHECK (redeemed_at IS NULL OR revoked_at IS NULL)
);

CREATE UNIQUE INDEX org_invites_open_email_idx
  ON org_invites (org_id, email_normalized)
  WHERE redeemed_at IS NULL AND revoked_at IS NULL;
CREATE INDEX org_invites_open_issuer_idx
  ON org_invites (org_id, created_by)
  WHERE redeemed_at IS NULL AND revoked_at IS NULL;

ALTER TABLE org_invites ENABLE ROW LEVEL SECURITY;
ALTER TABLE org_invites FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON org_invites TO schoty_app
  USING (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('schoty.org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE (revoked_at, redeemed_at, redeemed_user_id) ON org_invites TO schoty_app;

-- +goose Down
DROP TABLE org_invites;

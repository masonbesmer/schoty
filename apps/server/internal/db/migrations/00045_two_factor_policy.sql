-- +goose Up
-- V7-3 organization two-factor policy (ADR 0057). Owners may require members and guests
-- to have TOTP or a passkey. Only UPDATE is granted, like public_boards (00039), so an
-- imported organization starts with the policy off.
ALTER TABLE organizations ADD COLUMN require_two_factor boolean NOT NULL DEFAULT false;
GRANT UPDATE (require_two_factor) ON organizations TO schoty_app;

-- A confirmed TOTP factor or a passkey; service identities are not people and comply.
-- +goose StatementBegin
CREATE FUNCTION two_factor_compliant(person uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM users WHERE id = person AND kind = 'service')
    OR EXISTS (SELECT 1 FROM totp_factors WHERE user_id = person AND confirmed_at IS NOT NULL)
    OR EXISTS (SELECT 1 FROM passkey_credentials WHERE user_id = person)
$$;
-- +goose StatementEnd

-- +goose Down
DROP FUNCTION two_factor_compliant(uuid);
ALTER TABLE organizations DROP COLUMN require_two_factor;

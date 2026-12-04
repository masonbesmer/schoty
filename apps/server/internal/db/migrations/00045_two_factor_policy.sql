-- +goose Up
-- V7-3 organization two-factor policy (ADR 0057). Owners may require members and guests
-- to have TOTP or a passkey. Only UPDATE is granted, like public_boards (00039), so an
-- imported organization starts with the policy off.
ALTER TABLE organizations ADD COLUMN require_two_factor boolean NOT NULL DEFAULT false;
GRANT UPDATE (require_two_factor) ON organizations TO schoty_app;

-- +goose Down
ALTER TABLE organizations DROP COLUMN require_two_factor;

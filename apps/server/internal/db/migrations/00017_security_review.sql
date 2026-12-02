-- +goose Up
-- Security review fixes (2026-12-02).

-- At most one single sign-on identity per account (ADR 0008), so a link made through a
-- hijacked session cannot sit unnoticed beside the owner's. Earlier duplicates keep the
-- oldest link.
DELETE FROM oidc_identities o USING oidc_identities k
  WHERE o.user_id = k.user_id AND (o.created_at, o.issuer, o.subject) > (k.created_at, k.issuer, k.subject);
CREATE UNIQUE INDEX oidc_identities_one_per_user ON oidc_identities (user_id);

-- CI status only moves forward in time, so a replayed status webhook cannot turn a
-- failing pull request green.
ALTER TABLE git_links ADD COLUMN ci_updated_at timestamptz;

-- +goose Down
ALTER TABLE git_links DROP COLUMN ci_updated_at;
DROP INDEX oidc_identities_one_per_user;

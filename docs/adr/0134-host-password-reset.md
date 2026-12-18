# ADR 0134 — A host-side password reset for a locked-out administrator

- Status — Accepted (operator decision, 2026-12-17, QA finding A01-7)
- Date — 2026-12-18
- Amends — docs/03-security.md (recovery policy)

## Context

docs/03-security.md allows recovery only by an "owner-assisted audited reset or verified recovery codes; no fallback bypass". The owner-assisted reset is an administrator issuing a reset token in Settings, so an installation whose only administrator has lost the password (and has no recovery code, passkey or single sign-on with an admin group) has no way back in. `schoty admin setup-token` refuses once setup is done. The only route was editing the database by hand.

Whoever can run commands in the `app` container already holds the database credentials (`schoty_app`) and so can change any row; a CLI command on the host adds no authority, only a safe, audited way to use the one that exists.

## Decision

- `schoty admin reset-password <email>` (run as `docker compose exec -T app /usr/local/bin/schoty admin reset-password <email>`) issues the same one-time password reset token an administrator issues in Settings: single use, valid 24 hours, entered with a new password at `/reset`. It works for any person account, not only administrators; service identities are refused as unknown.
- In the same transaction it signs the account out of every session, so whoever might be using the lost password loses access at once, and writes the audit event `password.reset_issued` with no actor and `{"via": "host_cli", "sessions_revoked": true}`. The reset row names the account itself as its creator (the column is not nullable and there is no acting user).
- It prints the token and the `/reset` address separately. The token never goes into a URL (AGENTS.md: no secrets in URLs), so the "link" the operator hands over is the address plus the token.
- Completing the reset behaves as any reset does (`ResetPassword`): it revokes sessions and API tokens, other reset tokens and single sign-on links, and keeps TOTP and passkeys (ADR 0065, ID-6). An account with TOTP still needs its authenticator or a recovery code after the new password; when both are lost, an administrator resets the factors after signing in, or, for the sole administrator, the operator removes the rows as ADR 0066 describes.

## Consequences

- The recovery policy reads: owner-assisted audited reset, verified recovery codes, or a host-side audited reset by whoever operates the server; no bypass from the network.
- Anyone with shell access to the host can take over any account this way. That was already true through the database; the difference is that it is now audited and signs the account out.
- No schema or API change; the iOS app is unaffected.

# ADR 0102 — Account security self-service: recovery codes, passkey names, other sessions

- Status — Accepted 2026-12-18 (operator review)
- Date — 2026-12-14
- Amends — ADR 0066 (second-factor sessions; adds one more action it guards); extends the account endpoints of docs/04
- Amended by — ADR 0120 (Account › Sessions names the second step and hides half-signed-in sessions); ADR 0127 (a blank passkey name is refused; "Sign out all other sessions" counts only the sessions it listed); ADR 0193 (Sessions shows this one and the five latest; Sign out all other sessions is in its heading row)

## Context

The QA run of 2026-12-14 found three gaps on Account (A02-7, A01-8). The number of unused recovery codes was not shown anywhere, and the only way to get new codes was to disable and re-enable the authenticator, which leaves the account without a second factor in between. A passkey's name was set once, at registration (docs/03 promises "credential metadata"; the plan lists rename). "Sign out all other sessions" was a client loop of `DELETE /me/sessions/{id}`: not atomic, and a failure half way left some sessions open while the page said otherwise.

## Decision

1. **Recovery codes.** `GET /me/recovery-codes` returns `{remaining}`, the caller's unused codes (0 without an authenticator). `POST /me/recovery-codes` replaces every code, used or not, with ten new ones, returned only in that response. It needs a confirmed authenticator (else 409 `totp_state`), recent authentication (403 `recent_auth_required`), and — since a recovery code is a second factor — a session that signed in with a passkey or a TOTP or recovery code, the ADR 0066 rule for adding or removing a factor (else 403 `second_factor_required`). Audited as `mfa.recovery_codes_regenerated`.
2. **Passkey names.** `PATCH /me/passkeys/{passkey}` with `{name}` renames one of the caller's own passkeys (trimmed, at most 100 characters, as at registration); another account's or an unknown credential is 404. A name is a label, not a factor, so no recent authentication or second-factor session is needed. Audited as `passkey.renamed`.
3. **Other sessions.** `POST /me/sessions/revoke-others` ends every session of the caller except the calling one, browser and native alike, in one statement, and returns `{revoked}`. API tokens are not sessions and are unaffected (they are listed and revoked per workspace). It needs no recent authentication, like revoking one session. Audited once as `auth.other_sessions_revoked` with the count.
4. **Web.** Account › Two-step verification shows "N recovery codes left" (with a nudge at 3 or fewer) and "Make new recovery codes" behind the password; the new codes are shown with the existing copy and download controls. Each passkey has a name field and "Rename passkey". "Sign out all other sessions" makes the one call and says how many sessions ended.
5. **API tokens.** None of the three operations is open to API tokens (ADR 0044's deny-by-default list is unchanged).

## Consequences

- Contract: four additive operations and three small schemas (`RecoveryCodeStatus`, `PasskeyRename`, `RevokedSessions`); no migration. The iOS app is frozen and does not use them (docs/IOS-DEBT.md).
- Recovery codes can be replaced without a window with no second factor; a person who lost their codes but still has the authenticator signs in with it and makes new ones.
- A stolen password-only session cannot mint recovery codes for an account with an authenticator (it never gets past the second step).
- Tests: `TestAccountSecuritySelfService` (counts, regenerate with each refusal, old codes refused, rename own/other/unknown, revoke-others ends the others and keeps the caller and other accounts, audit rows).

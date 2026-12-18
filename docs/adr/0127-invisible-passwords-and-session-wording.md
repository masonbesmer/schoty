# ADR 0127 — Invisible passwords, password length in characters, and what Account says about sessions

- Status — Accepted 2026-12-18 (operator review)
- Date — 2026-12-15
- Amends — ADR 0120 (§1 method of a session, §2 pending sessions, §4 what Account says, §5 blank passwords), ADR 0008 (password length), ADR 0102 (passkey rename, sign out other sessions)

## Context

The third QA run of 2026-12-15 tested ADR 0120 and its neighbours (A01-13, A01-14, A01-15, A02-12 to A02-16, A13-1).

- A01-13, A02-16 (Question). ADR 0120 §5 refuses a password that is empty after trimming Unicode white space. Twelve zero-width spaces (U+200B), byte order marks (U+FEFF), Mongolian vowel separators (U+180E), Hangul fillers (U+3164) or blank Braille patterns (U+2800) are not white space, so such a password was accepted everywhere a password is set. ADR 0120's reason, "nobody means it", applies to a password nobody can see just as much.
- A01-14. The minimum was counted in characters and the maximum in bytes, while the message says "Use 12 to 256 characters": 129 Cyrillic letters were refused. The contract gave change password and administrator set a `maxLength` of 1024, every other password field 256.
- A01-15, A02-12, A02-13. ADR 0120 §4 ends the other sessions when the account gets its first second factor, by authenticator or by passkey, and says "Account says so beside 'Set up authenticator' and after enrolling". Account showed the note whenever the authenticator was off (also for an account that already had a passkey, where nothing ends), never beside "Add passkey", and said nothing after either enrolment.
- A02-14. "Sign out all other sessions" ends sign-ins waiting at the code prompt too (ADR 0120 §2), and its notice counted them, so the list showed two other sessions and the notice said five.
- A02-15. Renaming a passkey to white space only was accepted and wiped the name, although a missing or null name is refused since A02-10.
- A13-1 (Question). Sessions that finished their second step before migration 00085 kept `auth_method` `password`, so Account › Sessions said "with password" for them until they expired.

## Decision

1. **Blank passwords include invisible ones (A01-13, A02-16).** A password is blank when no character of it is visible: every character is Unicode white space, a control or format character (`Cc`, `Cf`: U+200B, U+200D, U+2060, U+FEFF, U+180E, U+00AD …), another default-ignorable code point (Hangul fillers U+115F, U+1160, U+3164, U+FFA0; variation selectors) or the blank Braille pattern U+2800. `ValidatePassword` refuses it with the same 422 field error code `blank`, now worded "A password cannot be only spaces or invisible characters.", on the same surfaces as ADR 0120 §5. A password with at least one other character is allowed, invisible characters and all. Existing passwords and sign-in are untouched, as in ADR 0120.
2. **Length in characters (A01-14).** The 12–256 rule counts Unicode code points at both ends, as JSON Schema's `maxLength` does. Sign-in verifies a password of up to 256 code points (at most 1024 bytes in UTF-8, checked first so hostile input stays cheap to refuse). The contract's change-password (`currentPassword`, `newPassword`) and administrator set-password fields say `maxLength: 256` like every other password field; the server never accepted more, so no client that worked stops working.
3. **Account says what a factor does to sessions (A01-15, A02-12, A02-13).** The note "Turning it on signs you out of your other sessions." beside "Set up authenticator", and a new note "Adding your first passkey signs you out of your other sessions." beside "Add passkey", appear only while the account has no second factor (no authenticator, no passkey), which is when the server ends sessions. After that enrolment Account says so: "Two-step verification is on. Any other sessions you had are signed out." or "Passkey added. Any other sessions you had are signed out." The web knows from what it shows whether the factor is the first; the contract is unchanged.
4. **The sign-out count is what the list showed (A02-14).** `POST /me/sessions/revoke-others` still ends every other session, pending and expired rows included, in one statement, but `revoked` counts only the ended sessions `GET /me/sessions` listed (signed in, not waiting for a code, not expired). The audit row `auth.other_sessions_revoked` keeps counting every ended row.
5. **A passkey name is not blank (A02-15).** `PATCH /me/passkeys/{passkey}` refuses a name that is blank by rule 1 (empty, spaces, tabs, ideographic spaces, zero-width characters) with 422 `validation_failed`, field `name`, "Enter a name of 1 to 100 characters.", and keeps the old name. A name given at registration stays optional, as before.
6. **Sessions from before the upgrade (A13-1).** Migration `00092_session_second_step_backfill` sets `auth_method` to `totp` or `recovery_code` for each live session that has `second_factor`, still says `password`, and has the `mfa.verified` audit row written when it finished its second step (that row has named the session and the step since TOTP sign-in existed; 00051 reads the same rows for `second_factor`). A session without such a row keeps `password`: one that turned on its first factor while signed in (it did sign in with a password), one whose audit row was purged, and a native session minted from a browser session. Down changes nothing: 00085's Down turns these back into `password`.

## Alternatives not chosen

- Refusing only the five characters the testers used: the next invisible character would pass. Refusing a password that contains any invisible character: a person may paste one by accident inside a real password, and ADR 0120 refuses only passwords that are blank as a whole.
- Unicode normalization (NFKC) of passwords before hashing: it changes what existing passwords hash to and is a policy change nobody asked for.
- Keeping the byte maximum and saying "bytes" in the message: people count characters, and the contract's `maxLength` already counts characters.
- A count of ended sessions in the confirm and passkey responses, so the notice could say how many: a contract change for a sentence the web can say from what it already knows.
- Labelling every `password` session with `second_factor` neutrally ("password and a second step"): it would also relabel sessions that signed in with a password and enrolled their first factor afterwards, which the audit trail tells apart.

## Consequences

- Migration 00092; the contract changes only in documentation and in `maxLength` of three password fields, which the server already enforced. The iOS app (frozen) needs nothing to keep working (docs/IOS-DEBT.md).
- A password of invisible characters only can no longer be set; an account that has one still signs in and can change it.
- Sessions that finished a second step before the upgrade are named correctly where the audit trail says how; the rest still say "with password" until they end (at most 30 days), as INSTALL's upgrade notes say.
- Tests: `TestValidatePasswordRefusesInvisibleOnly`, `TestPasswordMaximumCountsCharacters`, the revoke-others count in `TestSessionListNamesSecondStepAndHidesPending`, the blank rename assertions in `TestAccountSecuritySelfService`, `TestSessionSecondStepBackfillMigration`, and the e2e journeys in `apps/web/e2e/qa3-g4.spec.ts`.

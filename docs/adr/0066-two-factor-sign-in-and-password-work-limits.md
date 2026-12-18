# ADR 0066 — The two-factor policy counts how a session signed in; bounded password work

- Status — Accepted; interim lost-passkey procedure signed by the operator 2026-12-06 (docs/evidence/v1.0/operator-signoff.md item 2.1); amended by ADR 0098: an instance administrator's own second-factor reset and password set follow the factor-change rule; amended by ADR 0120: turning on a first second factor, or an administrator's reset, ends the person's other sessions
- Date — 2026-12-05

## Context

The v0.9 security review (docs/evidence/v0.9/security-review.md) found:

- **ID-1 (medium).** The organization two-factor policy (ADR 0057) checks enrollment, not sign-in: `two_factor_compliant()` (migration 00045) is true for a person with a passkey and no TOTP, and a password sign-in of that person opens a full session because only TOTP makes a session MFA-pending. The same holds for OIDC sign-in, for the native code exchange from such a session, and for a password set through an instance administrator's reset (ID-8). The comment on `CreatePasswordReset` claimed the reset "cannot bypass a second factor".
- **ID-2 (medium).** Setup, invitation redemption and password reset hash the submitted password (Argon2id, 19 MiB) before checking the token or setup state, without a rate limit.
- **ID-4 (low).** Sign-in limits are checked before the hash and counted after it, so parallel guesses pass the limit.
- **ID-5 (low).** Re-authentication allows 5 attempts a minute with no long-window cap and does not count toward the account's sign-in cap.
- **AZ-1 (low).** A public board stays live after the policy refuses its publisher.
- **AZ-3 (info).** A person the policy has just refused can join presence until the next delivery pass.

v0.9 is a feature freeze (docs/22): a security fix may change a contract only with an ADR naming the finding. This ADR is that record for ID-1 (contract: `callerCompliant` semantics, new problem code `second_factor_required`, migration 00051) and records the behaviour changes of the others.

## Decision

### ID-1: second factor per sign-in

- **Schema.** Migration `00051_session_second_factor.sql` adds `sessions.second_factor` and `auth_codes.second_factor` (`boolean NOT NULL DEFAULT false`). Table grants are unchanged.
- **When it is set.** A passkey sign-in (user verification required) creates the session with `second_factor`; completing an MFA-pending session with a TOTP or recovery code (`CompleteMFA`) sets it. Password, OIDC, setup and invitation sessions start without it. An authorization code copies it from the browser session and the native session inherits it, so native access tokens carry it (as `recent_auth_at` already is). Refresh keeps the session.
- **Enrolling and removing factors.** Confirming TOTP or registering a passkey on an account that had neither sets `second_factor` on the session that did it: the person just proved the new factor, and ADR 0057 promises that enrolling restores access without signing in again. Adding a factor to an account that already has one needs a session with `second_factor`; otherwise `POST /me/totp`, `POST /me/totp/confirm`, `POST /me/passkeys/options` and `POST /me/passkeys` answer 403 `second_factor_required`. Removing a factor of an account that has one (`DELETE /me/totp`, `DELETE /me/passkeys/{passkey}`) needs such a session too (403 `second_factor_required`). Without these rules a password alone could add a TOTP factor to a passkey-only account, or remove the passkey and enroll its own TOTP as the "first" factor (review R-1), and then sign in with password and TOTP, which would undo the fix; the same after an instance administrator's reset. A session with a second factor may still remove the last factor (ADR 0057): that leads to refusal, never to access. The same rule covers an instance administrator acting on their own account through `DELETE /admin/users/{user}/two-factor` and `PUT /admin/users/{user}/password` (ADR 0098): when the account has a factor, the session must have signed in with it (403 `second_factor_required`); acting on someone else's account is unchanged.
- **Compliance.** Under the policy a request is admitted when the person is compliant by enrollment (`two_factor_compliant`, unchanged) **and** the request's sign-in used a second factor: `identity.Principal.TwoFactorSession()` is `second_factor` for sessions and native tokens. Enrollment is still rechecked on every request, so removing the last factor still refuses a session that had one.
- **Personal API tokens keep the enrollment rule.** Creating one is an organization route, so under the policy only a session with a second factor (and recent authentication) can create one; tokens created before the policy was turned on keep working while their owner is enrolled, as ADR 0057 already says, and owners should review tokens when turning the policy on (INSTALL). Service identities and plugin installs stay compliant by kind.
- **Where it applies.** `enforceTwoFactor` (every organization route but the open ones), `/mcp`, the event stream (`AccessFingerprint` on subscribe and every delivery pass), and push and Live Activity delivery, which now also require the device's session to have `second_factor` (devices are session-bound). In-app and email notifications go to the person, not to a session, and keep the enrollment rule; the inbox itself is an organization route.
- **Contract.** `Organization.callerCompliant` becomes "the caller has TOTP or a passkey and, for a session or native token, signed in with it; or is a service identity". Web and iOS already show their two-factor screen when `requireTwoFactor && !callerCompliant`, so a passkey-only person who signed in with the password sees it; its text (and the 403 `two_factor_required` title) now also says to sign out and sign in again with the passkey or with password and authenticator code. No new screen or setting. Turning the policy on needs the owner's session to have signed in with a second factor (422 `two_factor_not_enrolled`, message adjusted), so an owner cannot lock themselves out by turning it on from a password session.
- **Backfill.** Conservative: `second_factor` is set only on live sessions whose `auth_method` is `passkey` or that have an `mfa.verified` audit entry targeting the session with the session's user as actor. Native sessions minted from a password-plus-TOTP browser session cannot be proven (the code does not link back to the browser session) and start false; in an organization with the policy on, those people sign in again in the app. `audit_events` forces row-level security with a policy only for the app role, so the migration lifts `FORCE` around this read (as 00006 does for `outbox_events`); otherwise a non-superuser owner would read no rows. Down drops both columns.
- **Instance admin reset (ID-8).** A reset sets a password and keeps the person's TOTP and passkeys (docs/03). With TOTP, the next sign-in still needs the code. A passkey-only account signs in with the new password alone, which no longer satisfies any organization's policy. The `CreatePasswordReset` comment now says this; INSTALL says it too.

### ID-2: password work checked first and bounded

- Setup checks `setup_completed_at` and the token, invitation redemption and password reset check that the token is open, before hashing; the claim inside the transaction stays authoritative.
- The three endpoints share a per-address limit of 20 attempts a minute (`ErrRateLimited`, 429).
- Every Argon2id hash or verification in the identity service runs under a process-wide bound of `min(4, GOMAXPROCS)` concurrent operations (about 76 MiB at most); requests beyond it wait and give up when their request context ends. No slot is awaited inside a database transaction: a sign-in's rehash and an organization invitee's password are hashed before their transactions (the invitation is pre-checked first, like the others).

### ID-4 and ID-5: reserved attempts

- Sign-in reserves the per-account-and-address and per-account attempts before the hash and gives them back when the sign-in succeeds or the attempt is refused by a limit, so parallel guesses never exceed the limits. The per-address limit counts all attempts, as before.
- Re-authentication keeps 5 attempts a minute per user and adds a cap of 30 failures an hour per user; its failures count toward the per-account sign-in cap (100 per 15 minutes), reserved and given back the same way. Sharing that cap means a distributed guessing attack that locks the account's sign-in for 15 minutes also blocks its step-up (re-authentication) for that time, and step-up failures can contribute to the lockout; accepted, as the cap itself is (ADR 0008).
- A reservation is given back only while its window is current (`ratelimit.Limiter.Reserve`), so it never credits the next window.

### AZ-1 and AZ-3

- Every public board request rechecks the publisher against the policy (enrollment; the publisher is a person, not a session) and answers 404 while the publisher is refused; it resumes when they enroll or the policy is turned off.
- A presence message checks the policy for the connection's sign-in before joining and ends the subscription with `permission_revoked` / `two_factor_required` if refused.

## Consequences

- People whose only factor is a passkey must sign in with it wherever the policy applies; password and OIDC sign-ins of such accounts see the two-factor screen. People who signed in before the upgrade without a provable second factor sign in again in those organizations.
- A session without a second factor cannot add a factor to an account that has one; the person signs in with the existing factor first. The same holds for removing one. Accounts without any factor are unaffected (anyone with their password could already act as them). A person whose only factor is a lost passkey can no longer change factors with the password alone; until a reset that removes passkeys exists (ADR 0065, ID-6), an operator deletes the person's `passkey_credentials` rows, after which the next factor they enroll is their first.
- The limits are in-process, per replica, as before (ADR 0008).
- ADR 0057's compliance rule is amended by this ADR; its note points here.

## Amendment (3.1.0, QA findings A02-9 and A02-1)

- **Only wrong passwords count toward the re-authentication limits.** A correct confirmation gives its attempt back to the 5-a-minute limit too, as it already did to the hourly and per-account caps (ID-5). Six correct confirmations in a minute are no longer refused; five wrong ones still are.
- **Account reuses the recent-authentication window.** After one correct confirmation, Account hides its password fields and sends the next set up, disable, new recovery codes, add or remove passkey and link or unlink single sign-on without asking again, for 9 minutes (one less than the server's 10-minute `RecentAuthWindow`, so the server never refuses a request the page sent without a password). A `403 recent_auth_required` brings the fields back. The server rules are unchanged: every one of those actions still requires a recent authentication.
- **Authenticator codes ignore white space.** `POST /auth/totp/verify` and `POST /me/totp/confirm` drop spaces and tabs before comparing, so "123 456" as apps show it is the same code; the web fields do the same. Recovery codes were already normalized.

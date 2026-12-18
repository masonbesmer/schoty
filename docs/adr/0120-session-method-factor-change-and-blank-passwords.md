# ADR 0120 — Session method and second step, sessions end when a factor is turned on or reset, no all-space passwords

- Status — Accepted 2026-12-18 (operator review); §1, §2, §4 and §5 amended by ADR 0127 (invisible characters are blank, the sign-out count, what Account says, labels of sessions from before the upgrade)
- Date — 2026-12-15
- Amends — ADR 0066 (second-factor sessions), ADR 0102 (Account › Sessions), ADR 0008 (password policy: length only, plus this one rule)

## Context

The QA run of 2026-12-15 found four gaps in how sessions and passwords are handled (A02-9, A02-11, A01-10; A03-18 is recorded here because it is the same kind of trace question).

- A02-9. Account › Sessions named every browser session "with password", even one that finished sign-in with an authenticator code or a recovery code, because the second step was never recorded (the `auth_method` CHECK allowed password, passkey, oidc, setup and invite only, while the web already had labels for "totp" and "recovery_code"). Sessions made by an invitation or by setup showed no method, and a password sign-in that stopped at the code prompt was listed as a signed-in session although the API refuses it with 401 `mfa_required`.
- A02-11. Turning on a second factor, or an administrator resetting someone's factors, left that person's other sessions signed in with the strength they had.
- A01-10. A password of twelve spaces was accepted everywhere a password is set. ADR 0008's length-only policy allows it, but nobody means it.
- A03-18. Moving a member to Guest removes their manager and contributor grants (ADR 0010); the audit log showed only `from` and `to`.

## Decision

1. **Method of a session (A02-9).** Migration `00085_session_second_step_method` widens the CHECK on `sessions.auth_method` to `password | passkey | oidc | setup | invite | totp | recovery_code`. Completing the second step (`CompleteMFA`) sets `auth_method` to `totp` or `recovery_code`, the method already written to the `mfa.verified` audit row. Nothing else reads `auth_method`; native sessions minted from an authorization code carry the value the browser session had. Down turns those rows back into `password`.
2. **Pending sessions are not listed.** `GET /me/sessions` leaves out sessions with `mfa_pending`. They stay revocable in bulk (`revoke-others` still ends them), and they expire as designed: a pending session lives `MFAPendingTTL` (10 minutes) and fails `Authenticate` after that; rows of expired sessions are not purged, as before.
3. **Labels.** The web names `invite` "an invitation" and `setup` "the setup token", beside the existing labels. The contract is unchanged (`authMethod` is a free string).
4. **Sessions end when a factor is turned on or reset (A02-11).** When confirming an authenticator, or registering a passkey, gives the account its first second factor, every other session of the person (browser and native) ends and the acting session stays. When an administrator resets someone's factors (`DELETE /admin/users/{user}/two-factor`), all of that person's sessions end; an administrator resetting their own keeps the acting session. API tokens are not sessions and stay, as in ADR 0102. Adding a second factor to an account that already has one, and removing one, do not end sessions: they already need a session that signed in with a factor (ADR 0066). Each ending is audited as `auth.other_sessions_revoked` with `{count, reason}` (`second_factor_enabled` or `admin_two_factor_reset`) when any session ended. Account says so beside "Set up authenticator" and after enrolling.
5. **No password of whitespace only (A01-10).** `ValidatePassword` refuses a password that is empty after trimming Unicode white space, with 422 `validation_failed` and the field error code `blank` ("A password cannot be only spaces."), wherever a password is set: setup, change, reset, invitation redeem (instance and workspace) and administrator set. The length rule (12–256) and everything else are unchanged; spaces inside a password and around other characters stay allowed. Existing passwords are not touched, and sign-in does not apply the rule, so an account that already has such a password can still sign in and change it.
6. **Audit of dropped grants (A03-18).** The audit row `workspace.member_role_changed` for a move to Guest gets `removedGrants`, a list of `{project, role}` for the manager and contributor grants ADR 0010 removed (absent when there were none). The choice over separate `project.grant_revoked` rows: one row per change keeps the role change and what it cost together, and does not bump every project's version a second time.

## Alternatives not chosen

- A separate `second_factor_method` column instead of widening `auth_method`: more schema for one label.
- Ending the other sessions on every factor change: removing or adding a further factor already needs a factor session; ending sessions there would sign people out for no new risk.
- Also ending the target's API tokens on an administrator's reset: ADR 0066 and the reset's purpose (a lost device) concern interactive sign-in; "sign out everywhere" (`/admin/users/{user}/sign-out`) already exists for tokens.
- Refusing all passwords with leading or trailing spaces, or requiring character classes: a policy change the owner did not ask for.

## Consequences

- Migration 00085; no contract change. The iOS app (frozen) shows `authMethod` as text; it may meet the new values (docs/IOS-DEBT.md).
- A person who enrolls an authenticator is signed out of their other browsers and devices, and an administrator's reset signs the person out: both are the intended outcome, now stated in the UI.
- Tests: `TestSessionListNamesSecondStepAndHidesPending`, `TestSecondFactorChangesEndOtherSessions`, `TestSessionSecondStepMigration`, `TestValidatePasswordRefusesWhitespaceOnly`, the change-password, admin-set and invite assertions in `TestSoftDeleteAndAccountAdministration`, the removed-grants assertion in `TestWorkspaceMemberAdministrationAndLastOwner`, and the e2e journeys in `apps/web/e2e/qa2-f7.spec.ts`.

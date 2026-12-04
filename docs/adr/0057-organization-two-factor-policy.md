# ADR 0057 — Organization two-factor policy

- Status — Accepted
- Date — 2026-12-04

## Context

V7-3 (docs/20 "Organization two-factor policy") lets an organization owner require members and guests to have a second factor. TOTP and passkeys exist since P1 (docs/03); API tokens are admitted per operation by `admitToken` (ADR 0044); the event stream rechecks access on every delivery pass (ADR 0023).

## Decision

- **Setting.** `organizations.require_two_factor boolean NOT NULL DEFAULT false` (migration `00045_two_factor_policy.sql`). The app role gets only `UPDATE (require_two_factor)`, as with `public_boards` (00039), so an imported organization starts with the policy off.
- **Contract.** `Organization.requireTwoFactor` (the setting, on every organization read and list) and `Organization.callerCompliant` (read-only: the caller has a confirmed TOTP factor or at least one passkey, or is a service identity). docs/20 called the read field `twoFactorRequired`; one name for the setting and its read is clearer, so the read uses `requireTwoFactor` and a client shows the enrollment screen when `requireTwoFactor && !callerCompliant`. `PATCH /orgs/{org}` accepts `requireTwoFactor`; absent keeps the setting, the current value is a no-op. Changing it needs an owner (admin 403 `forbidden`), then recent authentication (403 `recent_auth_required`, in both directions), and turning it on needs the caller to be compliant (422 `two_factor_not_enrolled`).
- **Compliance.** Computed in the organization query itself (`GetMyOrganization`, `ListMyOrganizations`): `users.kind = 'service'` or a `totp_factors` row with `confirmed_at` or a `passkey_credentials` row. Nothing is cached, so enrolling restores access on the next request of the same session, native token or API token, and removing a factor refuses it on the next one.
- **One choke point.** `enforceTwoFactor` runs in the generated API's router group right after `admitToken` (so personal API tokens and native bearer tokens are covered like sessions) and refuses with 403 `two_factor_required` every route whose pattern starts with `/api/v1/orgs/{org}`, except `GET /api/v1/orgs/{org}`. That covers issues, search, views, attachments and their content, exports, dashboards, the inbox, the agent protocol and token management. A non-member or an unknown organization is passed through to the route's own 404, so the policy reveals nothing about other organizations. `/mcp` is bound to the token's organization and applies the same check to every request. The git and automation webhooks are signed callers, not people, and stay outside. Account-security endpoints (`/me/totp`, `/me/passkeys`, `/me`, sessions) are not organization-scoped and stay open. A test walks the router and requires 403 `two_factor_required` on every organization route but the three open ones, so a new route cannot skip the check.
- **Exempt.** Service identities and plugin installs (whose tokens belong to service identities) are compliant by kind. Other organizations of the same person are unaffected.
- **Event stream.** `AccessFingerprint`, which runs on subscribe and before every delivery pass, returns `ErrTwoFactorRequired` for a refused person; the stream sends `permission_revoked` with `code: "two_factor_required"` and closes with 4403. Turning the policy on writes `organization.updated`, which wakes subscribers at once; a person who removes their last factor is refused at the next heartbeat (20 s) or event.
- **Removing the last factor** (TOTP disable, passkey delete) is allowed and leads to refusal, not blocked. Blocking would keep a person who lost an authenticator from cleaning up and would add a policy lookup across organizations to the account endpoints; refusal is what the policy promises anyway, and enrolling again restores access.
- **Audit.** Each change writes `organization.two_factor_policy_changed` with details `{"requireTwoFactor": true|false}` besides the usual `organization.updated`.

## Deviations

- **Member notification.** Notifications are issue-bound (`notifications.issue_id NOT NULL`, the inbox shows an issue key and title), and the inbox is an organization route that the policy closes to exactly the people it concerns. Members therefore learn of the change in-app through the `organization.updated` event (every member's stream; clients refetch the organization and see `requireTwoFactor`/`callerCompliant`) and, for non-compliant people, through `permission_revoked` with `two_factor_required`, rather than through an inbox row. No notification kind is added.
- **Strict scope.** Only reading the organization is open: a refused person cannot revoke their personal API tokens or leave the organization until they enroll (their tokens are refused anyway).
- Notifications (in-app rows, email, push) are still written and delivered for a refused person: the policy governs routes and the stream, not the notification fan-out.

## Consequences

- Every organization request costs one more short read transaction (the organization query with two `EXISTS` lookups by primary or indexed key).
- Web (V7-6) and iOS (V7-7) show the enrollment state from the organization read and from `two_factor_required`, and must resubscribe after the person enrolls, since `permission_revoked` stops reconnecting today.

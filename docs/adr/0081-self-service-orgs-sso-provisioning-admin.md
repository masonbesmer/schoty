# ADR 0081 — Self-service organizations, single sign-on provisioning, soft delete, and account administration

- Status — Accepted
- Date — 2026-12-09

## Context

Schoty was invitation-only. Only instance administrators created organizations, single sign-on never created or matched accounts, nothing could be deleted, and instance administrators could not manage other people's accounts. The operator asked for organizations people create themselves, sign-in through Authentik that provisions and links accounts and grants administrator rights by group, deletion of organizations and projects, and an administrator view of every account.

## Decision

- **Organizations.** Any active person can create an organization with recent authentication; they become its owner. Instance administrators list every organization (`GET /admin/orgs`) and reach one by joining it as an owner (`POST /admin/orgs/{org}/join`), recorded as `organization.admin_joined`. Admin status still grants no content access by itself: access is a real membership that the organization's owners can see.
- **Soft delete.** `organizations.deleted_at` and `projects.deleted_at` (migration 00058). Owners delete their organization; owners and admins delete a project; an instance administrator can delete either. Each needs recent authentication and is audited. A deleted organization cannot be scoped: `db.ScopeOrg` refuses it with an error that is `tenancy.ErrNotFound`, so row-level security hides every row and every route answers 404. Project access queries ignore deleted projects. The background-job and public-lookup functions skip both, which covers due recurrences, automations, git polling, notification email, agent leases and approvals, AI reservations, public boards and API tokens. Instance administrators restore organizations (`POST /admin/orgs/{org}/restore`); outbox events left unstaged while the organization was deleted are staged by the restore (QA 2026-12-15 A13-2). Organization owners and admins, or instance administrators, restore projects (`POST .../projects/{project}/undelete`). Data is kept until it is purged (ADR 0082).
- **Single sign-on provisioning.** A sign-in with an identity that has no link resolves in this order:
  1. An ID token without an email, or whose email is not marked `email_verified: true`, is refused. Nobody can link or provision an address they do not own.
  2. An active person whose normalized email matches exactly is linked.
  3. Otherwise a new account is created without a password.
- **First sign-on.** Before setup, single sign-on can claim the instance only when `SCHOTY_OIDC_ADMIN_GROUP` is configured and the person is a member of it. Without the setup token, that group is the gate. That person becomes the instance administrator and completes setup, under the same `instance_settings` lock as `/setup`. Without an admin group, setup needs the setup token as before.
- **Groups.**
  - `SCHOTY_OIDC_USER_GROUP`, if set, is required to sign in or be provisioned through single sign-on.
  - Members of `SCHOTY_OIDC_ADMIN_GROUP` are instance administrators. The flag is granted and revoked at each single sign-on, but the last active administrator is never removed.
  - Groups are read from `SCHOTY_OIDC_GROUPS_CLAIM`, which defaults to `groups` (Authentik's default).
- **Passwords.**
  - `PUT /me/password` sets one's own password without email. If a password exists, the current one is required, rate limited like re-authentication. An account without one needs a recent sign-in, such as a fresh single sign-on.
  - Other sessions are signed out.
  - Unlinking single sign-on is refused while the account has no password.
- **Account administration.** Instance administrators can list people, change a person's name, email, status and administrator flag, set their password, reset their two-factor methods, sign them out everywhere, and unlink their single sign-on (`/admin/users...`). Each action needs a session with recent authentication and is audited. Disabling a person signs them out everywhere, API tokens included. Administrators cannot disable or demote themselves, and the last active administrator stays.

## Consequences

- This supersedes the invitation-only and "no linking by email" rules in docs/03-security.md and ADR 0009 for instances with single sign-on configured. Trust in the provider's `email_verified` claim is now part of the security model. An operator who does not trust the provider for that leaves single sign-on unconfigured or sets a user group.
- Every tenant transaction makes one more primary-key lookup, the deletion check in `db.ScopeOrg`.
- A deleted organization's rows, files and audit events remain until it is purged (ADR 0082).

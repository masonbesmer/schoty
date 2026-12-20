# ADR 0103 — Grant administration by project managers: whom to grant, and changing a role in place

- Status — Accepted 2026-12-18 (operator review)
- Date — 2026-12-14
- Amends — ADR 0010 ("The member directory is available to owners and admins"), ADR 0011 (project managers "list and change grants")

## Context

ADR 0011 lets project managers list and change grants, and docs/03 says a project manager administers access grants. The QA run of 2026-12-14 found that a manager who is not a workspace owner or admin could not do it in the web app (A03-1): the grant form filled its person list from `GET /workspaces/{workspace}/members`, which ADR 0010 keeps for owners and admins because it carries every member's email. A stopgap (QA batch B7) used `assignable-users`, which lists only people who can already read the project, so a manager of a private project could never add anyone new. Separately (A03-10), a grant's role could not be changed: the client had to revoke and grant again, which is not atomic (a failed grant leaves the person without access) and is two audit records for one decision.

## Decision

1. **Grantable users.** `GET /workspaces/{workspace}/projects/{project}/grantable-users` lists, in id order and paged, the active members and guests of the workspace with `id`, `displayName` and workspace `role`, never email; plugin identities are left out (their grants belong to their install, ADR 0053). Only callers who administer the project may call it (403 for others who can read it, 404 when it is hidden). This narrows ADR 0010: the member directory with emails stays for owners and admins; a project manager gets names and roles, which is what granting needs. The role lets the web leave out owners and admins (who manage every project already) and mark guests (viewer or guest commenter only).
2. **Change a role in place.** `PATCH /workspaces/{workspace}/projects/{project}/grants/{grant}` with `{role}` changes the role in one transaction, for project managers, with the project's ETag (`If-Match`, 428 without, 412 stale) and recent authentication, like creating and revoking grants. It applies the same target rules as granting (a guest only viewer or guest commenter: 422 `ineligible_member`; plugin identities refused), bumps the project version, and records `project.grant_updated` with `{userId, from, to}` in the audit log and the outbox (delivered, like the other grant events, to the project's administrators). The same role returns the grant unchanged, without a new version or audit row. The answer is the grant with the new ETag.
3. **Web.** Settings › Projects › Access grants names every grantee for managers too, offers each grant's role as a select (a lower role asks first, with the app's confirmation), and fills "Grant access to" from grantable-users for managers who are not owners or admins.

## Consequences

- Contract: two additive operations and the `ProjectGrantUpdate`, `GrantableUser` and `GrantableUserPage` schemas; no migration. The iOS app does not administer grants (docs/IOS-DEBT.md).
- A project manager learns the names and workspace roles of everyone active in the workspace (needed to grant a private project to someone who cannot see it yet); emails stay hidden.
- Tests: `TestProjectGrantRoleInPlaceAndGrantableUsers` (no email, paging, 404/403 for non-managers, role change with version, audit details, same role, 412/428/422/404/403, guest limits, recent authentication).

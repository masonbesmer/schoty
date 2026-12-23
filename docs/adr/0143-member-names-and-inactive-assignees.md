# ADR 0143 — Workspace members read each other's names; disabled people stay on their issues

- Status — Accepted; carried through to every place the server sends a name by ADR 0173
- Date — 2026-12-18
- Amends — ADR 0010 (member directory), ADR 0059 (assignable people and names)
- QA — 419a3f8a findings A17-6, A08-2, A12-2

## Context

Names reached the web only through two lists: the member directory (`GET /workspaces/{w}/members`, owners and admins, with emails, ADR 0010) and the assignable people of a project (ADR 0059: contributors and managers get everyone, anyone lower only themselves). A workspace member who only views a project therefore saw colleagues as "Person 1e23" on board cards and dashboard widgets and "Name not shown" in the issue and its activity, while the same names reached them in notifications and the Inbox (A17-6, A08-2). There was no rule behind the difference: one list was about emails, the other about whom one may assign.

Assignees and person-field values were filtered to active accounts when read. After a workspace archive import, people without an account on the target server get a disabled account (ADR 0123), so their assignments disappeared from every issue until an administrator enabled them, and an edit of the issue's assignees then dropped them for good (A12-2).

## Decision

**Names.** `GET /api/v2/workspaces/{workspace}/people` (`listWorkspacePeople`) lists the workspace's people, persons and service identities, in id order with the usual cursor: `id`, `displayName`, `active` and `kind`, never an email or a role. Every member, admin and owner gets everyone; a guest gets only themselves, so guests keep the placeholder (ADR 0022's guest limits are unchanged). API tokens need `issues:read`. A name is not access: the list says nothing about which projects a person can read, and the assignable list (ADR 0059) still decides whom a person may assign. The member directory with emails stays with owners and admins.

The web takes names from this list wherever it names a person by id: board cards, list rows, filters, the issue's assignees, creator and activity, person fields, dashboard widgets grouped by assignee and the agents dashboard. For members, a person still missing from it has left the workspace, so the issue view says "Former member" or "Person without access" instead of "Name not shown"; guests still read "Name not shown".

**Disabled people.** An issue's assignees and person-field values include people whose account is disabled (still workspace members, not guests). An issue whose only assignees are disabled is not "Unassigned". Clients mark them: the web shows "<name> (inactive)". People already on an issue or in a field value may stay when the issue's assignees or the value change; only people added by the change must be assignable now (ADR 0059's rule), so a disabled account can be kept but not added.

## Consequences

- One rule for names across board, issue, activity, Inbox and dashboards; it matches what notifications already said.
- A workspace member can list every member's name, which a project-scoped viewer could not before. Emails, roles and project access stay hidden; guests are unaffected.
- After a workspace import, assignments of people without an account show at once, marked inactive (INSTALL "Moving a workspace between servers").
- Contract: one new operation and two schemas (`WorkspacePerson`, `WorkspacePersonPage`); TypeScript and Go regenerated, Swift not (iOS freeze, docs/IOS-DEBT.md).

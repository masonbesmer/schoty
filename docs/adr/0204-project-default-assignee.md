# ADR 0204 — A project's default assignee

- Status — Accepted (the owner asked for it on 2026-12-26, per project; how it works was chosen while building and is not reviewed by him yet)
- Date — 2026-12-26
- Amends — ADR 0034 (what a template leaves open), ADR 0059 (who may be assigned)

## Context

The owner wants new issues to be his unless he says otherwise. An automation rule (ADR 0043) can do that, but it assigns after the fact as a
second change, needs one rule per project, and the New issue dialog cannot show it.

## Decision

1. **A setting of the project.** `projects.default_assignee_id` (migration 00202): one person or service identity, or nobody. Project managers
   change it with the project's other settings (`PATCH …/projects/{project}`, `defaultAssigneeId`; null clears it), with its version and a recent
   sign-in. It must be someone who can be assigned in the project (ADR 0059), else 422 on the field. The audit log says from whom to whom.
2. **The server applies it,** when an issue is made and neither the request nor its template names assignees. So it holds for the web app, the API,
   MCP, automation rules, recurring issues and sub-issues alike. An empty list in the request means nobody and wins.
3. **It counts as a normal assignment:** the person is notified, and rules on "issue assigned" run.
4. **It never stops an issue from being made.** Someone who lost access, became a guest or was disabled is passed over, and the settings say so.
   A template differs: its assignees fail the request, because its author chose them for that kind of issue. When the membership ends, the project
   has no default again (foreign key).
5. **Imports keep what the file says.** A CSV row without an assignee stays without one: an import records existing work, and would otherwise
   notify the person once per row. A workspace archive keeps the setting, except for a service identity, which is no member after an import.
6. **The New issue dialog shows it** in the Assignees chip, where it can be changed or taken off.

## Consequences

- Issues that exist already do not change, and neither does an issue moved into the project.
- Everyone who can read the project can read the id of its default assignee, as they can the assignees of its issues.

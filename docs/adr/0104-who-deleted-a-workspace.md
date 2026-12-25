# ADR 0104 — Who deleted a workspace, and typing its name before a purge

- Status — Accepted 2026-12-18 (operator review)
- Date — 2026-12-14
- Amended by — ADR 0193 (the question names the workspace once, in the field)
- Amends — ADR 0081 (the instance's workspace list), ADR 0082 (the purge confirmation)

## Context

ADR 0081 lets owners and instance administrators delete a workspace and instance administrators restore or purge it (ADR 0082). The QA run of 2026-12-14 (A03-13) found that `/admin` showed a deleted workspace as "Name (slug, deleted)" only: `workspace.deleted` is written to the workspace's own audit log, which nobody can read while it is deleted and which the purge erases, and the instance log gets only `workspace.purged`. The administrator had nothing to decide between Restore and Delete permanently with, and the purge was one click after a generic confirmation. The options were (a) also write an instance-scope `workspace.deleted` event, (b) return who and when on `/admin/workspaces`, (c) ask for the name before a purge. (a) would change ADR 0054's rule that workspace events stay in the workspace's log; (b) and (c) were chosen.

## Decision

1. **Stored.** `workspaces.deleted_by` (migration `00070_workspace_deleted_by`, nullable, `ON DELETE SET NULL`, allowed only while `deleted_at` is set). Deleting a workspace sets it to the actor in the same statement as `deleted_at`; restoring clears both. The migration fills it for workspaces already deleted from the actor of their latest `workspace.deleted` audit event; Down drops the column.
2. **Shown.** `GET /admin/workspaces` items gain optional `deletedById` and `deletedByName` (the person's current display name) next to `deletedAt`. `/admin` › Workspaces shows a deleted workspace as "Name (slug, deleted <date and time> by <name>)".
3. **Purge confirmation.** "Delete permanently" asks in the app's dialog with a field "Type <name> to confirm"; the button stays disabled until the workspace's name is typed exactly. This is a client guard on top of the server's rules (instance administrator, recent authentication, only a deleted workspace), which are unchanged; the API takes no name.
4. **Audit model unchanged.** `workspace.deleted` stays in the workspace's own log; the instance log still gets `workspace.purged` (ADR 0054, 0082).

## Consequences

- Contract: two optional fields on an existing response; existing clients ignore them. The iOS app has no instance administration (docs/IOS-DEBT.md).
- After a purge the row is gone, so who deleted it is gone too, as before; the instance log's `workspace.purged` names the administrator who purged.
- The shared confirmation (`ask()` in `apps/web/src/confirm.tsx`) gains an optional `typed` text for other irreversible actions.
- Tests: `TestWorkspaceDeletedByMigration` (backfill from the latest event, live rows empty, the check, Down), `TestAdminWorkspaceListNamesWhoDeleted` (set on delete, cleared on restore, 403 for non-administrators).

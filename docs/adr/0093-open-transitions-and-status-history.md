# ADR 0093 — Open transitions, status history and the issue creator

- Status — Accepted 2026-12-18 (operator review); default amended by ADR 0097: open transitions are off where rules exist (migration 00067, creation and first publication of rules), and Settings warns when both are on
- Date — 2026-12-14
- Amended by — ADR 0191 (the section is called "Status history")

## Context

Every status change in Schoty goes through a transition of the issue's workflow (ADR 0055 and earlier). The built-in workflow only has Plan, Start, Complete, Cancel and two Reopens, so an epic in To do could only go to In progress. On 2026-12-14 the operator, comparing with Huly, asked: "I should be able to transition any issue to any state. I just noticed I couldnt transition the epic in schoty to any state but in progress from todo." In the same pass the operator asked for Huly's "State History:" list in the properties panel (each status the issue has been in and how long it spent there) and for "Created by, assigned to all apply to epics as well."

Schoty recorded that a status changed (`issue_activity.kind = 'issue.transitioned'`, the audit log) but not from what to what or when an issue entered each status, so a history could not be shown. `issues.creator_id` existed but the API did not expose it.

## Decision

1. **Open transitions, a workflow setting.** `workflows.open_transitions` (boolean, default true; migration `00064_status_history` turns it on for every existing workflow). It belongs to the workflow, not to a version, so it applies at once to every project and type bound to any version and needs no draft or publication. The built-in workflow of a type with no bound workflow always has open transitions; to restrict moves, bind a workflow and turn the setting off.
2. **What open means.** For an issue in status A and a target B of the same workflow:
   - a defined transition from A to B exists: it decides, exactly as before (condition, transition fields, validator, approvals, the open-blocker warning). A direct move cannot get around a defined transition whose rules fail;
   - none exists: with open transitions the issue moves directly. The move is an ordinary issue mutation: tenant and project access (contributor or better), If-Match version, idempotency key, the target in the issue's bound workflow, the issue lock, and audit, outbox event `issue.transitioned`, activity, status-changed notifications and automation triggers in the same transaction. Transition fields are refused (`fields` → 422) and there is no blocker warning (the warning belongs to defined transitions; Huly has none).
3. **API.**
   - `IssueTransition` takes exactly one of `transitionId` (unchanged) and `toStatus`. `toStatus` takes the single defined transition from the current status to it, else the direct move. Several defined transitions answer 409 `transition_choice_required` with `transitions`, as board moves do; no route and a closed workflow answer 422 `transition_unavailable`. Both or neither are 422 `validation_failed`.
   - `WorkflowTransitionPage` gains `openTransitions` and `directStatuses` (statuses the caller can reach by a direct move; empty for read-only callers). `items` is unchanged.
   - `Workflow` gains `openTransitions`; `PUT /workspaces/{w}/workflows/{id}/settings` (`WorkflowSettings`, If-Match revision, workspace owners and admins, recent sign-in; bumps the revision; audit `workflow.settings_updated`).
   - Bulk edit and automation "transition" actions (which name a status) and the MCP `transition_issue` tool use the same rule; CSV import moves directly when it can.
   - A board move with no defined candidate into the column moves directly to the column's default status if reachable, else to its first reachable status in workflow order. Choice prompts for several defined transitions are unchanged.
4. **Status history.** A new table `issue_status_changes (workspace_id, issue_id, id, from_status, to_status, version, changed_at)` is written by an `AFTER UPDATE OF status` trigger on `issues` (SECURITY DEFINER, row security off, keyed on the changed row, like ADR 0055's approval reset), so every path that changes a status — transitions, direct moves, boards, bulk, automation, imports, workflow publication remapping — records it in the changing transaction. `version` is the issue version the change produced. RLS as every tenant table; the app role may SELECT and INSERT (workspace import copies exported rows); rows go with the issue (`ON DELETE CASCADE`, so purge works). The table is exported and imported with the workspace.
   - Backfill: no earlier values exist. An issue with a recorded `issue.transitioned` activity gets one row (`from_status` NULL, its current status, at the last such activity); an issue never transitioned needs none.
   - `GET /workspaces/{w}/issues/{id}/status-history` (`IssueStatusHistory`, anyone who can read the issue): periods newest first, each `status`, `statusName`/`statusCategory` from the issue's current workflow (absent when the status left it), `enteredAt` and `leftAt` (absent for the current status). The oldest period starts at the issue's creation when its first change's `from_status` is known; with no changes the current status runs from creation. At most the 500 newest changes are read.
   - `IssueActivity` gains optional `fromStatus` and `toStatus`: the status change of the same issue version, if any.
5. **Creator.** `Issue.creatorId` (optional) exposes `issues.creator_id`; absent for issues from before creators were recorded.
6. **Web.**
   - The status picker (issue properties) lists the workflow's statuses in order: the current one checked, each defined transition (several to one status each named in the row's detail), then — with open transitions — every other status. Picking a defined transition sends `transitionId` (the open-blocker confirmation still gates it); any other sends `toStatus`. A status whose transition's condition fails is listed and picking it says why. Without open transitions it lists only the allowed transitions, as before. Quick add in a status group moves a new issue straight to its status when it can.
   - The properties panel gets a "Created by" row (avatar and name) after Priority, for every type including epics; Assignees was already shown for every type. The panel ends with "State History:" (muted label), one row per period: category icon and name, the time spent on the right ("21 days", "3 hours", "57 minutes", "less than a minute"), the current one counting up each minute; the row's tooltip gives the dates.
   - The activity feed reads "Status set to **In progress**" for a status change whose values are known, else "Changed the status".
   - Settings → Workflows shows an "Open transitions" checkbox above the draft, saved at once with the workflow revision.

## Consequences

- A workspace that relied on the built-in workflow to stop, say, Backlog → Done no longer does; to keep a strict path, bind a workflow and turn open transitions off. Defined transitions keep their rules, so approvals, validators and required fields still guard the transitions that have them.
- Integration tests that expected "no transition" on open workflows now turn the setting off or expect the direct move (bulk, MCP, backlog move-to-board).
- Changing the setting bumps the workflow revision, so an open draft editor reloads.
- `IssueTransition.transitionId` is no longer required in the contract; the server still accepts every earlier request. iOS is frozen: recorded in docs/IOS-DEBT.md (the Swift SDK's workflow fixture round-trip needs the regenerated SDK).
- Left out: an actor per status change (the history shows statuses and times, the activity feed shows who), per-transition choice of the target status in a board column with several directly reachable statuses (the default or first one is used), and history before this migration beyond the backfill.

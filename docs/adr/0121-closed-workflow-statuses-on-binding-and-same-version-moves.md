# ADR 0121 — Binding a closed workflow and moving within one version follow its rules

- Status — Accepted 2026-12-18 (operator review)
- Date — 2026-12-15
- Amends — ADR 0114 (§1 approvals, §3 `failedRules`, §4 the same-version exemption) and ADR 0017 (binding keeps statuses of the same category)

## Context

ADR 0114 made a project move into a closed workflow keep the issue's status only where the mover could have reached it under that workflow's rules. It exempted a move between two bindings of the same workflow version: "the issue reached it under the same rules". The QA run of 2026-12-15 afternoon showed that premise is false (A07-1, Major, confirmed 6 of 6 in C01; the third round on this hole). A manager of any project put an issue in Done on the open built-in workflow, bound their project's type to the same closed workflow version as START (binding keeps every status of the same category without asking whether the rules allow it), then moved the issue to START: it landed in Done with the required field empty and no approval, or in Canceled although only START's managers may cancel. A07-2 (Question) showed the exemption also ignores the mover's role in the destination: role conditions are per project, so "the same rules" are not the same people. A07-3: a move refused because a status on the way sits behind an approval gave an empty `failedRules`. C01 noted that the rebinding was audited as `project.updated` with empty details.

The rule this ADR enforces: an issue never arrives in, or is left by a binding in, a status of a closed workflow that the person acting could not have put it in under that workflow's rules in that project.

Every way an issue's project, type binding, workflow version or status can change, and what guards it:

| Path | Who | Guard |
|---|---|---|
| Create, quick add, template, sub-issue | contributors | initial status only |
| Transition (REST, bulk edit, board, MCP, automation), CSV import | contributors, agents, rules | the workflow's transitions and rules (ADR 0055, 0093, 0097) |
| Project move | contributors of both projects | ADR 0114, amended here (§2) |
| Binding a type to a workflow version | project managers | §1 (new) |
| Binding by a workspace owner or admin | owners, admins | category check only (§1) |
| Publishing a version (moves every binding to it), open-transitions setting | owners, admins | ADR 0017, 0097 |
| Workspace import, backup restore | owners | the archive |
| Trash and restore | contributors | keep project and status |
| Issue type change | — | does not exist |

Options considered:
1. Drop the same-version exemption and walk with no approvals on every move. Simple, but an issue whose Done sits behind an approval could then never move between two projects sharing a strict workflow, which ADR 0114 deliberately kept.
2. Keep the exemption and guard only the binding. Closes A07-1 but leaves A07-2: the destination role is still ignored.
3. Guard the binding, and on a same-version move walk the destination's rules with the issue's approvals counted as given. Chosen.

## Decision

1. **Binding.** `PUT /projects/{project}/issue-types/{type}/workflow` by a person who is not a workspace owner or admin, to a workflow whose open transitions are off, keeps each issue's status only when it is the initial status or one the binder could reach in this project under the new version: the walk of ADR 0114 §2, with the binder's role, the issue's fields, links and relations as they are, and no approvals (they were given under another workflow). Trashed issues count: restoring keeps the status. Otherwise the binding is 409 `binding_status_unreachable` and changes nothing; `detail` names the issues by key (at most ten, then how many more) and says to change their status first or ask a workspace owner or admin; `failedRules` names the rule kinds. Not checked: rebinding the version the type already has (nothing changes), a workflow with open transitions (statuses are free there), and workspace owners and admins, who can open the workflow, set any status and close it again, so the check would only cost them a detour.
2. **Same-version moves.** A move between two bindings of the same workflow version is no longer exempt. It walks the destination's rules like any other move into a closed workflow (the mover's role in the destination, the issue's fields after the move's `customFields`, its links and relations), except that `approvals` rules count as met: with §1, the issue reached its status under this version's rules, approvals included, or a workspace owner or admin put it there. A move into another version, or from another workflow, counts approvals as none (ADR 0114 §1).
3. **`failedRules` of a refusal.** The kinds of the rules that failed on the transitions from a status the walk reached into the unreached statuses on a path to the issue's status (ADR 0114 §3 named only the transitions into the status itself, so a status behind an approval further back gave none, A07-3). It is still empty when no defined transition leads there. The web's Move to project dialog phrases `approvals` for a move as "a transition on the way there needs approvals, which do not move with an issue".
4. **Audit.** A binding records `project.updated` with details `typeKey`, `workflowId`, `workflowVersion`, `previousWorkflowId` and `previousWorkflowVersion` (null for the built-in workflow). The bindings a publication moves record `typeKeys`, `workflowId`, `workflowVersion` and `reason: "workflow_published"`.
5. **The dialog (A04-1).** The Move to project dialog names the destination's workflow as "the same workflow as now" only when the workflow and version match, "version N of the same workflow" when only the workflow does, else "a different workflow"; for a bound destination it says the issue keeps its status "if that workflow's rules let you put it there".

## Consequences

- A project manager can no longer bind a closed workflow to a type while its issues sit in statuses they could not reach under it; they change those statuses first, or a workspace owner or admin binds it. Owners and admins are unaffected.
- A contributor in one project and in another that share a workflow version can no longer land an issue in a status whose role condition they do not meet in the destination; moving an approved issue between such projects still works.
- An issue whose required field was cleared after it reached Done no longer moves to another project on the same version without the field (give it in the move's `customFields`).
- Trust stays with workspace owners and admins: an issue they bound into a guarded status, or that sat in one while they had the workflow open, moves on a same-version move with its approvals counted as given.
- No schema change. Contract change additive: the problem code `binding_status_unreachable` and the descriptions of `bindProjectWorkflow`, `moveIssue` and `Problem.failedRules`. iOS: docs/IOS-DEBT.md.
- Tests: `TestEveryWayIntoAClosedWorkflowStatus` (table over the paths above), `TestMoveIntoClosedWorkflowFollowsItsRules` (same-version role), `rules.test.ts`, e2e `qa3-g1.spec.ts`.

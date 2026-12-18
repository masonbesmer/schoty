# ADR 0114 — Project moves follow the destination's closed workflow

- Status — Accepted 2026-12-18 (operator review); §1, §3 and §4 amended by ADR 0121: a same-version move follows the destination's rules with approvals counted as given, binding a closed workflow is checked, `failedRules` names blocking rules further back
- Date — 2026-12-15
- Amends — ADR 0055 (§Reset: a moved issue keeps its status id) and ADR 0097 (§6: the paths that follow the setting)

## Context

ADR 0097 closed every workflow with rules so that nothing reaches a guarded status without meeting its rule, and the QA run of 2026-12-15 confirmed that every status-changing path refuses (REST, PATCH, bulk edit, board drag, automation, API tokens, MCP, CSV import, quick add). One path was left: a project move. ADR 0055 §Reset says "a moved issue keeps its status id, which then belongs to the other project's workflow", and the move checked only that the destination workflow has that status in the same category (ADR 0014). So a contributor could move an issue to a project on the built-in workflow (always open), set Done or Canceled there, and move it back: it landed in Done without the required field or the approval, or in Canceled although only managers may cancel (A07-1, confirmed as C01-1, 5 of 5 over the API and 4 of 4 in the web). AGENTS.md: "never bypass workflow validation"; docs/02: a move must "validate destination type/workflow/fields". The move's audit record also had empty details, so the audit log could not show it.

Options considered:
1. Put every moved issue in the destination's initial status. Simple and safe, but it loses real state: moving a finished issue between projects would reopen it.
2. Let the mover pick the arrival status (a new optional field). Additive, but it needs a contract change, a status list per destination in every client, and the same reachability check behind it anyway.
3. Keep the status when the mover could have put the issue there in the destination; refuse otherwise, naming the rules.

## Decision

1. **Rule.** When the destination type's workflow has open transitions off, a move keeps the issue's status only when it is the workflow's initial status, or a status the mover could reach from it there: through defined transitions whose condition and validator all pass. They are evaluated as for a transition (ADR 0055), on the issue as it arrives:
   - the mover's role in the destination project;
   - the issue's fields, including the `customFields` given with the move;
   - its links, children, blockers and relations as they are;
   - no approvals. The move clears them (ADR 0055 §Reset), so a status behind an `approvals` rule is never reached by a move.
2. **Evaluation.** None of these facts changes along the way, so a transition either passes from wherever it starts or never does. The server walks the defined transitions breadth-first from the initial status, in the move's transaction and under the workspace lock.
3. **Refusal.** Otherwise the move is 422 `move_status_unreachable` and changes nothing. `failedRules` names the kinds of the rules that failed on the transitions into the status from the statuses the walk reached. It is empty when no defined transition leads there. The title says to change the status first. The web's Move to project dialog shows it as "START's Task workflow doesn't let OPS-2 arrive in Done: a required field is empty. Change its status here first, then move it and continue with START's transitions."
4. **Unchanged cases.**
   - An open destination keeps the status as before (ADR 0093). Its rules guard only their own pairs, and Settings warns (ADR 0097 §5).
   - A move between two projects whose type is bound to the same workflow and version keeps the status: the issue reached it under the same rules and the same setting.
   - The category check of ADR 0014 still comes first (`invalid_issue_workflow`).
5. **Paths.** `POST /issues/{issue}/move` is the only move path. Bulk edit does not move between projects (ADR 0036), and neither MCP nor automation has a move action, so the check sits in the single move mutation. Any future move path must call it.
6. **Audit.** `issue.moved` records details `fromProjectId`, `fromKey`, `toProjectId`, `toKey` and `status`: ids, keys and the status id, never content. A manual `PUT /workflows/{id}/settings` records `openTransitions` and `previousOpenTransitions` (A07-2). The automatic close on publication keeps `{"openTransitions": false, "reason": "rules_published"}`.
7. **Bulk edit outcome (A07-3).** ADR 0036 is unchanged: each issue takes all of the changes or none, in its own transaction. A failed status change therefore also holds back the other changes for that issue, so that half an edit never lands. The web's result now says which changes the updated issues got, that the failed ones got none of them, and (when a status was one of several changes) that applying the others again without the status makes them.
8. **Rule-free restricted workflows after the upgrade (A13-1).** Migration 00067 is unchanged: it closes only workflows with rules (ADR 0097 §2), so a rule-free workflow that only limited which transitions exist stays open after the upgrade. Settings › Workflows now shows a note, in the warning style, on an open rule-free workflow whose published transitions do not join every pair of statuses: issues can also move between statuses that no transition joins. INSTALL "Upgrades" tells the owner to check these workflows.

## Consequences

- Moving a finished issue into a project whose workflow guards Done with an approval is refused. The mover changes its status first, moves it, and goes through the destination's transitions (approvals are given there). Moves within one workflow version are not affected.
- A move may still put an issue in a status the mover reached in the source by legitimate means that the destination would not allow, but only into an open workflow, which the owner chose.
- No schema change. The contract change is additive: a new problem code, and descriptions of `moveIssue` and `Problem.failedRules`. iOS shows the problem's title (docs/IOS-DEBT.md).
- Tests: `TestMoveIntoClosedWorkflowFollowsItsRules` (refusals naming field-required, approvals and role; the move with the field given; a manager's move; rule-free and initial statuses; same workflow version; open destination; audit details of the move and of the settings change).

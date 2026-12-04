# ADR 0055 — Workflow conditions from Git links and approvals

- Status — Accepted
- Date — 2026-12-04

## Context

V7-1 (docs/20 "Integration-derived conditions", "Approval-driven conditions") activates the condition kinds docs/05 reserved for later: transitions that depend on linked pull/merge requests and on approvals by other people. Rules are typed and evaluated server-side on the transaction's state (docs/05); no path may bypass them (AGENTS.md). Git links (ADR 0032, 0039, 0040) store each pull/merge request's state and combined CI status.

## Decision

- **Rule kinds.** `WorkflowRule.kind` gains `git-pull-request` (`prState` `open` or `merged`), `git-ci-passing` (no parameters) and `approvals` (`count` 1–10, optional `role` `manager` or `contributor`). They are valid as conditions and validators and inside `and`/`or`/`not`. Validation is strict: a parameter of another kind, a missing parameter, `count` outside 1–10 or any other role is 422 `invalid_workflow`.
- **Git evaluation.** Both kinds read the issue's own `git_links` rows of kind `pull_request` in the transition's transaction, never the provider and never filtered by the caller's view of connections. `git-pull-request` is true when one link is in `prState`; `open` also matches `draft` (a draft is an open pull request on both GitHub and GitLab). `git-ci-passing` ignores links in state `closed` (closed unmerged) and is true when at least one link remains and every remaining link's stored combined CI status is `success`; a missing status counts as not passing, a stale one as stored.
- **Approvals.** Table `issue_approvals` (organization, issue, user, time); a row is one person's approval of the issue's current status. `POST /orgs/{org}/issues/{issue}/approvals` records the caller's approval (repeating it keeps the first), `DELETE …/approvals/mine` withdraws it, `GET …/approvals` lists them oldest first (user id, display name, time) to anyone who can read the issue. Writing needs permission to edit issues in the project (contributor or manager; viewers and guests 403), a person (service identities 403) and is not open to API tokens (403 `token_not_allowed`, which also covers plugins); an unreadable or trashed issue and another organization are 404. POST and DELETE need `If-Match` with the issue's version (428 missing, 412 stale) so an approval always refers to the status the approver saw; they return the list with the unchanged issue `ETag`.
- **Counting.** The `approvals` rule counts approvers other than the user performing the transition whose effective project role, computed when the rule is evaluated by the normal access code, is at least `role` (default `contributor`): `manager` counts for both, `contributor` only for `contributor`. Demotion, losing project access or deactivation removes an approval's weight without deleting it; leaving the organization deletes it (foreign key to the membership).
- **Reset.** An `AFTER UPDATE OF status` trigger on `issues` deletes the issue's approvals whenever its status changes, in the same transaction, whatever path changed it (transition, board move, bulk edit, automation, agents, workflow publication remapping).
- **One path.** User transitions, board moves, bulk edits and automation (which runs as bulk edit) all evaluate rules through `transitionState`/`applyTransition`; links and approver roles are loaded there only when the bound workflow uses these kinds.
- **Errors.** `transition_unavailable` and `transition_validation_failed` gain `failedRules`: the kinds of the leaves that decided the failure (the first false child of `and`, every child of a false `or`, through `not`). They never contain link titles, URLs, SHAs, CI details or approver ids.
- **Side effects.** A change (not a repeated approve or an empty withdrawal) writes issue activity (`issue.approved`, `issue.approval_withdrawn`), an audit record with the status, and the outbox event `issue.approvals_changed` (resource the issue, delivered like other issue events: readers of its project only). Approving notifies the issue's assignees with the new kind `approved` (in-app by default), through the normal fan-out that skips the actor and anyone who cannot read the issue. The issue version does not change.
- **Schema.** Migration `00043_issue_approvals.sql`: the table with tenant RLS, `SELECT, INSERT, DELETE` for the app role, the reset trigger, and `approved` in the notification kind constraints. `issue_approvals` is in `ExportExcluded`: approvals belong to one status and to members of the source server.

## Consequences

- A stale CI status can allow a transition until the next poll or webhook updates the link; the rule documents stored state, not the provider's current state.
- Any edit that bumps the issue version makes a pending approve return 412; the client refetches and approves again.
- Approvals are not imported; after an import, people approve again.
- Web and iOS show the new rule kinds, approvals and `failedRules` in V7-6 and V7-7.

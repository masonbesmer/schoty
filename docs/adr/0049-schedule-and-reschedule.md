# ADR 0049 — Schedule and reschedule

- Status — Accepted
- Date — 2026-12-03

## Context

V5-1 (docs/17) adds calendar/timeline data and a previewed, all-or-nothing reschedule along `blocks` relations. docs/05: no implicit changes across projects or to locked issues; no effort estimates. Decisions in docs/17: finish-to-start with zero lag, only `blocks` schedules, locked issues are reported as conflicts.

## Decision

- **Schedule.** `GET /orgs/{org}/schedule?from=&to=` (both dates, `to − from` ≤ 400 days) returns non-trashed issues of readable projects whose `[start ?? due, due ?? start]` overlaps the range, ordered by start (or due) date then id, at most 2,000 with `truncated`; each with key, title, project, dates, status category, assignees and version. Milestones whose `[start ?? target, target ?? start]` overlaps the range come from every readable project, or, when a filter or view applies, from the projects of the returned issues. `dependencies` are live `blocks` relations with both ends in the result.
- **Filter in a GET.** `filter` is a JSON-encoded `IssueFilter` query parameter (≤ 8,192 characters) evaluated by the saved-view filter builder, so the same AST, reference checks and 422 `invalid_issue_filter` apply. `viewId` uses a readable saved view's filter (unreadable references are treated as for saved views); both together are 422. A JSON body would need POST; the task names GET and a plain string parameter works in all three generated clients (proven by the TS contract test). Filters are not secrets.
- **Algorithm.** From the issue, walk `blocks` successors breadth-first over non-trashed issues in readable projects (unreadable successors are neither walked nor reported); more than 500 issues is 422 `reschedule_too_large`. The issue takes the requested dates (an omitted date keeps its value; normal date validation). The rest are evaluated in topological order (Kahn) with the root as the only source: an issue whose start (or due date, if it has no start) is on or before the latest due date among its walked predecessors needs to move. It moves to start the day after, keeping `due − start`, unless locked: `other_project` (not the root's project), `closed` (status category done or canceled), `no_dates` (start or due missing). A locked issue keeps its dates, which its own successors then see. Issues never reached because they lie on or after a cycle are `cycle` conflicts and are not moved; an edge into the root (a cycle through it) reports the root as a `cycle` conflict while its own change stays. Satisfied successors are neither changed nor reported.
- **Not editable.** Only issues in the root's project can move, and preview requires the caller to be able to edit issues there (else 403; unreadable 404), so docs/17's "not editable" lock cannot arise separately and has no reason code.
- **Plans are stored server-side.** The tenancy service has no signing key, and adding one means key management and rotation; a row is simpler. Preview stores, in `reschedule_plans` (migration `00035`, RLS), the SHA-256 of a random 256-bit token, the caller, the issue, the effective dates, a SHA-256 digest of the planned changes and conflicts (which include every changed issue's version) and `expires_at = now() + 10 min`; expired rows are pruned on the next preview. The token is returned once in the response body and sent back in the request body, never in a URL.
- **Apply.** `POST …/reschedule {token}` runs in one transaction under the organization write lock: the plan row is deleted (single use; on failure the transaction rolls back and the row remains until it expires); another user's plan is 403; unknown, expired or another issue's plan is 409 `reschedule_plan_invalid`. The plan is recomputed with the caller's current authorization and compared with the stored digest; any difference (an issue version, a relation, a status category, access) is 409 `reschedule_plan_stale` and nothing is applied. Each change then runs the same code as `PATCH /issues/{issue}` (`updateIssueChange` inside `issueMutationIn`) with the planned version as `If-Match`, so validation, workflow status check, activity, audit, outbox event and automation matching happen per issue, in the same transaction.
- API tokens cannot call the new operations (not added to `tokenOperations`).

## Consequences

- A preview is cheap to discard; an apply never partially succeeds and never overwrites a change made after the preview.
- The 2,000-issue limit truncates; clients show the flag and narrow the range or filter.
- Rows in `reschedule_plans` are short-lived and not exported.

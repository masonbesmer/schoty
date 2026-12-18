# ADR 0113 — Issues waiting for the caller's workflow approval

- Status — Accepted 2026-12-18 (operator review); what the Approvals page and the issue menu say amended by ADR 0122
- Date — 2026-12-14
- Amends — ADR 0055 (approval conditions)

## Context

ADR 0055 added the `approvals` rule kind: a defined transition needs a number of approvals of the issue's current status, optionally from managers. Approvals are given on the issue only (its "…" menu). An approver had no list of the issues waiting for them; the Approvals page lists agent approvals only (QA finding A07-7). Watching notifications tell people about approvals given, not about approvals needed.

## Decision

1. **Endpoint.** `GET /workspaces/{workspace}/approvals/issues` (`listIssuesAwaitingApproval`, tag workflows) returns an `IssuePage` ordered by id, with the usual `cursor` and `limit` (1–100; 400 `invalid_page` otherwise). An issue is listed when all of these hold:
   - it is live (not trashed) in a project that is not archived, where the caller is a contributor or manager (the roles that may approve, ADR 0055);
   - its project binds a published workflow version to its type, and a defined transition from the issue's status has an `approvals` rule in its condition or validator, and the caller's role counts for the rule (a `manager` rule needs a manager);
   - the issue has fewer approvals of its current status than the largest count such a rule needs;
   - the caller has not approved it.
2. **Not weighed.** Whether the approvals already given still count (the approver's current role, ADR 0055's evaluation-time rule), other rules of the transition, and whether the caller can perform the transition. Approving there may not be enough on its own; the transition still evaluates every rule, so no path bypasses validation.
3. **Who may call.** Signed-in people. A service identity gets an empty list (it never approves); API tokens are refused (403 `token_not_allowed`: the route is not in the token table). A foreign or unknown workspace is 404. Read-only, so no audit event.
4. **Web.** The Approvals page shows "Issues waiting for your approval" under the agent approvals: key, title and project, an Approve button that approves with If-Match (a 412 refreshes the list and says so), and Load more in pages of 50. The sidebar's pending dot still counts agent approvals only.
5. **Cost.** The server reads the bound workflow versions of the caller's projects once per request, then one query over the matching (project, type, status) triples. Large workspaces with many bound workflows pay per request; there is no new index or table.

## Consequences

- Approvers find issues waiting for them without being watchers.
- The list is computed, not stored: it is always current, and realtime issue events refresh it in the web.
- iOS does not show the list until it adopts the endpoint (docs/IOS-DEBT.md).

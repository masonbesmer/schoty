# ADR 0155 — Unmet transitions in the Status menu, the session-ended screen, role-aware access fingerprint, named status in notifications

- Status — Accepted 2026-12-18 (operator review)
- Date — 2026-12-17
- Amends — ADR 0093 (open transitions and the status picker), ADR 0056 (notifications), docs/04 realtime (`resync_required`)

## Context

The 3.1.0 release QA run (2026-12-17, build 419a3f8a) found, among others:

- A07-10: a transition whose rules are not met (a role, required fields, links, approvals) is simply missing from the Status menu, so people cannot tell why the status they expect is not offered. Owner decision: show it disabled, with the reason.
- A01-1, A09-3: when the session ends (signed out in another tab, expired, revoked), each data request fails with its own error and the page keeps showing stale data. Owner decision: a 401 on any data request switches the tab to "session ended" with a sign-in link that keeps the address, without losing typed text where feasible.
- A17-7: a project grant that changes only what someone may do (viewer to manager and back) in a project they could already read did not reach their open tabs; the realtime access fingerprint held only the workspace role and the readable project set.
- A17-13: a status-change notification did not say which status the issue moved to.
- A04-4: an upload over the workspace's attachment quota said only that the quota was reached.

## Decision

1. **Unavailable transitions.** `WorkflowTransitionPage` gains `unavailable: UnavailableTransition[]` (`id`, `name`, `to`, `failedRules`). For a caller who may change the issue it lists the defined transitions from the current status whose condition fails now, with the failed rule kinds (`flow.Explain`); for a read-only caller it is empty. The web lists them in the Status menu as disabled rows with "Not available: <rules>" under the name. Nothing about which transitions may be taken changes.
2. **Session ended.** The web treats a 401 with code `unauthenticated` from any API path except `/api/v2/auth/*` as the end of the session: it clears its query cache and shows "Your session ended" with "Sign in again" linking to `/login?next=<current address>`, and lists any unsent comment, reply or description text read-only with a Copy button. A realtime `permission_revoked` first asks `/me`, so an ended session shows this screen rather than "Access changed". No server change.
3. **Role-aware access fingerprint.** `AccessFingerprint` hashes the workspace role and, per readable project, the project id with the actor's effective role there. A grant or revoke that changes only the role therefore sends `resync_required` with reason `access_changed`, and the open tab refetches projects and capabilities.
4. **Named status in notifications.** A `status_changed` notification stores the new status's name, as named when it happened, in `Notification.message` (until now only automation notices used it). The contract's description says so; the schema is unchanged.
5. **Quota detail.** An upload refused with `attachment_quota` says how much of the quota is left ("The file does not fit: X of the workspace's Y attachment quota is left."). Code and title are unchanged.

## Consequences

- One more read per transitions request for mutators (the failed edges are found from data already loaded). Clients that ignore `unavailable` see no change.
- A tab whose session ended stops showing stale data and keeps typed text visible until the person copies it; a draft in the New issue dialog is kept in local storage as before.
- A role change causes one refetch in the affected person's open tabs; nothing more is sent.
- Notifications of status changes made before this change have no status name and read as before.
- iOS (frozen) is unaffected until it decodes `unavailable` or shows `message` for status changes; recorded in docs/IOS-DEBT.md.

# ADR 0036 — Bulk edit

- Status — Accepted
- Date — 2026-12-03
- Amended by — ADR 0144 (`customFields` in bulk changes)

## Context

docs/04: "Bulk mutation later returns explicit per-item results, each validated; atomic only if explicitly requested and bounded." docs/05: "Bulk edit validates per issue." V2-3 adds it to web and iOS.

## Decision

- `POST /orgs/{org}/issues/bulk` takes up to 100 issues, each with the version the caller saw, and one set of changes: priority, add/remove labels, add/remove assignees, start/due date set or clear, target status, or move to trash (alone).
- Each issue is edited under its own row lock through the same code as single edits: version check (412 per item), project authorization (an issue the caller cannot read is reported as not found, without metadata), field validation, label and assignee applicability. A target status resolves to the single workflow transition from the issue's current status into it, then runs that transition's condition, validator and blocked-warning check. No transition is 422 `transition_unavailable`; several is 422 `ambiguous_transition` (the board asks; bulk does not guess). An issue already in the status keeps it.
- **Non-atomic (default).** Each issue commits in its own transaction with its own audit and outbox records, so one failure does not block the others.
- **Atomic.** All issues in one transaction; the first failure rolls back every change and the response has `committed: false`, the failing item's problem, and `not_applied` for the rest.
- **Idempotency.** `Idempotency-Key` is required. The per-item outcomes and problems (never issue content) are stored in `bulk_edit_receipts`; a retry with the same key and body returns them with issues reloaded under current authorization, and a different body is 409. If the server stops part-way through a non-atomic run, no receipt exists: a retry reapplies, and items that already changed fail with 412, which is accurate.
- Bulk moves between projects are not offered; a project move changes keys and needs per-issue choices.

## Consequences

- Clients must send versions; a stale list fails item by item instead of overwriting newer edits.
- Receipts grow with use; they hold IDs, outcomes and problem codes only.

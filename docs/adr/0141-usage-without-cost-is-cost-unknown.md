# ADR 0141 — Usage without a cost is "cost unknown", not a budget breach

- Status — Accepted
- Date — 2026-12-17
- Amends — ADR 0046 (agent protocol, usage), docs/STATUS V4-8 review fix M1

## Context

Since review fix M1 (V4-8), usage reported without `costMinor` while an applicable budget had a money limit was recorded as a breach of that budget: `breached_at`, `budget.breached`, run `cancel_requested`, requester notified. QA report 419a3f8a, A11-4: any adapter that cannot price its usage (the reference adapter in a non-USD run, the self-hosted executor, ADR 0048 and 0079) had every run asked to stop as soon as a money budget existed, however small the spend, and Settings › Budgets showed "Limit passed" at a fraction of the limit. The owner decided that unknown cost must not count as a breach.

## Decision

- Usage without a cost is stored with a null cost, as before, and is **cost unknown**: it counts against token limits, never against money limits. No `breached_at`, no `budget.breached`, no cancel request, no notification for it.
- A money limit is passed only when measured spend (the sum of known costs, or the reservation's estimate) exceeds it.
- `AgentUsageResult` gains `costUnknown` (true when any usage of the run came without a cost); `AgentRun` gains `costUnknown` for lists. The web shows a neutral "Cost unknown" badge on such runs instead of "Budget exceeded", and the run page says money limits cannot be checked.
- Reservations still refuse a run whose currency differs from an applicable money budget (M1's first half stands).

## Consequences

- An adapter that cannot price usage can overspend a money budget unnoticed; the badge and the run page make the gap visible, and token limits still apply. Operators who need a hard money cap must use an adapter that reports cost.
- Budgets marked breached by unknown-cost usage before this change keep their `breached_at` until the budget is edited.

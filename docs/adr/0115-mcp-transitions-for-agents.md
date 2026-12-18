# ADR 0115 — MCP: where an issue can move, replayable transitions, private tool lists

- Status — Accepted 2026-12-18 (operator review)
- Date — 2026-12-15
- Amends — ADR 0047 (MCP tools `get_issue` and `transition_issue`, `tools/list`), ADR 0098 §2

## Context

The QA run of 2026-12-15 (A11) drove Schoty over MCP end to end and left three findings on the issue tools:

- **A11-1.** `transition_issue` worked out the move from the issue's current options before calling the service: a target reached by a defined transition became `{transitionId}`, any other `{toStatus}`. The idempotency receipt fingerprints that request. On a retry the issue is already in the target status, the same arguments resolve to `{toStatus}`, the fingerprint differs, and the retry was refused with 409 `idempotency_conflict` instead of replaying the result, as REST, `create_issue` and `add_comment` do. On a closed workflow (ADR 0097) every retry failed this way.
- **A11-2.** Since the fix of the old A11-9 the server decides a move by status, and a refusal is the REST problem (`transition_unavailable`, or `transition_validation_failed` with `failedRules`). No MCP tool said which statuses an issue can move to, so an agent could only try status names one by one, each try counting against its 30 writes a minute. REST has `GET …/issues/{id}/transitions`; MCP had nothing like it. The owner drives Schoty from agents over MCP every day.
- **A11-3.** `tools/list` results carried `cacheScope: "public"` (the SDK's default when the server sets none), although since ADR 0098 the list depends on the token.

## Decision

1. **`get_issue` says where the issue can move.** Its output gains `availableTransitions` (`{id, name, to}`: the defined transitions from the current status whose conditions the token's user meets now; validators are checked when moving) and `directStatuses` (the statuses reachable without a defined transition, when the workflow has open transitions, ADR 0093). Both come from the same `ListIssueTransitions` as REST `GET …/transitions`, so they follow the issue's read access and the user's project role (a user who cannot change issues gets empty lists), and they never describe a project the caller cannot read: the issue is found first, with the token's workspace and, for a run token, its run's project. The lists are filled only when the token may call `transition_issue` (the `issues:write` scope and, for a run token, a plan that grants the tool, ADR 0078); otherwise they are empty. Rules themselves are not shown, only their outcome for this user, as on REST. A separate `list_transitions` tool was not chosen: an agent reads the issue before moving it anyway (it needs `expectedVersion`), and one call keeps the read rate low.
2. **`transition_issue` sends the move as asked.** `status` (an id, or a name in any letter case, resolved against the workflow's statuses) becomes `{toStatus}`, always; the service then applies the one defined transition to that status with its rules, or moves directly when the workflow is open, exactly as REST `toStatus` (ADR 0093). The new optional `transition` argument (a transition id from `availableTransitions`) becomes `{transitionId}`; it is needed only where several defined transitions lead to the same status, which the service answers with `transition_choice_required` and the candidates (now listed in the tool error). Exactly one of `status` and `transition` is given; `status` is no longer required by the schema. Because the request no longer depends on the issue's current status, a retry with the same `idempotencyKey` and arguments carries the same fingerprint and replays the original result. Before, a target reached by several available transitions was silently given to one of them; now the agent chooses.
3. **Refusals say where to look.** A `transition_unavailable` or `transition_choice_required` tool error ends with "get_issue lists the issue's availableTransitions and directStatuses."; a move to the status the issue is already in also says "the issue is already in <status>". The unknown-status error still lists the workflow's statuses.
4. **`tools/list` is private to the caller.** The server's `SetCacheable` policy sets `cacheScope: "private"` on every cacheable result (only `tools/list` today); `ttlMs` stays 0. Responses stay `Cache-Control: no-store`.

## Consequences

- The MCP contract grows additively: two output fields, one optional input argument, and `status` optional; existing calls keep working. No REST or OpenAPI change, so nothing for the iOS app.
- `get_issue` costs one more read transaction for a token that may move issues.
- A move to a status that several available transitions reach is no longer made by picking one: the agent gets the candidates and passes `transition`.
- Clients that cached `tools/list` across tokens in a shared intermediary must not; none is known.

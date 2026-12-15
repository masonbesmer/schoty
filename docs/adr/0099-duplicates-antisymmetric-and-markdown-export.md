# ADR 0099 — Antisymmetric duplicates and a fuller Markdown export

- Status — Proposed
- Date — 2026-12-14
- Amends — ADR 0016 (relations)

## Context

The pre-production QA run of 2026-12-14 found that two issues could each be stored as a duplicate of the other (A04-11): ADR 0016 refuses only blocker cycles, and the unique index on live edges covers one direction. The owner decided to implement the recommendations of docs/evidence/v2.1/qa-2026-12-14/proposals.md.

## Decision

1. **Duplicate edges are antisymmetric (A04-11, option a).** Creating a `duplicates` edge from A to B (also when sent as `duplicated-by` from B) while the live edge B `duplicates` A exists is refused with 409 `issue_relation_exists` ("These issues are already linked as duplicates the other way round."), checked in the relation's transaction under the organization lock, like the blocker cycle check. `relates` stays symmetric-unique and `blocks` keeps its cycle rule. Removed edges do not count. Existing pairs that duplicate each other are left as stored; either edge can be removed as before.

## Consequences

- A client that tried to record both directions gets 409 for the second one; nothing else changes.

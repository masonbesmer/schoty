# ADR 0099 — Antisymmetric duplicates and a fuller Markdown export

- Status — Accepted 2026-12-18 (operator review)
- Date — 2026-12-14
- Amends — ADR 0016 (relations), ADR 0038 (issue Markdown export)

## Context

The pre-production QA run of 2026-12-14 found that two issues could each be stored as a duplicate of the other (A04-11): ADR 0016 refuses only blocker cycles, and the unique index on live edges covers one direction. It also found that the per-issue Markdown export (ADR 0038, "metadata" left open) leaves out the milestone, the parent and the relations (A04-10). The owner decided to implement the recommendations of docs/evidence/v2.1/qa-2026-12-14/proposals.md.

## Decision

1. **Duplicate edges are antisymmetric (A04-11, option a).** Creating a `duplicates` edge from A to B (also when sent as `duplicated-by` from B) while the live edge B `duplicates` A exists is refused with 409 `issue_relation_exists` ("These issues are already linked as duplicates the other way round."), checked in the relation's transaction under the organization lock, like the blocker cycle check. `relates` stays symmetric-unique and `blocks` keeps its cycle rule. Removed edges do not count. Existing pairs that duplicate each other are left as stored; either edge can be removed as before.
2. **Markdown export names milestone, parent and relations (A04-10).** `GET …/issues/{issue}/markdown` adds `Milestone` (its name) and `Parent` (`KEY-n: title`; a parent is in the same project, so the reader can read it) to the detail list, and a `## Relations` section before the description with one line per live relation, newest edge last, such as `- Blocked by ENG-3: Title` (kinds read Blocks, Blocked by, Duplicates, Duplicated by, Related to). Relations to trashed issues or to issues in projects the reader cannot read are left out, as in the relations list; at most 1,000 are listed.

## Consequences

- A client that tried to record both directions gets 409 for the second one; nothing else changes.
- The Markdown file gains lines; anything parsing it by position should look for the labels instead. No contract shape changes.

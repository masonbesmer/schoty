# ADR 0205 — Asking for changes to a plan

- Status — Accepted (the owner asked for it on 2026-12-26; how it works was chosen while building and is not reviewed by him yet)
- Date — 2026-12-26
- Amends — ADR 0046 (approval states), ADR 0077 (what `answer` holds), ADR 0078 (the plan's approval), ADR 0194 (the approval card)

## Context

A plan could only be approved or rejected, and a rejection ends the run. To change one detail, a person had to reject the plan, rewrite the
issue and start a run that planned from nothing. The owner: "Respond to the same session with the requested changes, update its plan, resend in
the exact place in Schoty as the old one (don't show the old one as well, only the newest plan)."

## Decision

1. **A third decision.** `POST …/approvals/{approval}/request-changes` with `changes` (1 to 8,000 characters), by the people who may approve. The
   approval ends as `changes_requested` (migration 00203) and keeps the text in `answer`; the audit log records its length, not its text.
2. **The run goes on.** The server sets the plan stage running again, so the agent can ask questions while it revises, and nothing the plan gates
   can start. The agent reads the changes from its heartbeat, reports the stage succeeded and requests a new approval. There is no limit on rounds:
   each one needs a person.
3. **Only for agents that can do it.** The agent sends `revisable: true` with the plan. Without it there is no button and the server answers 409
   `plan_not_revisable`: an older adapter would fail the run on a state it does not know.
4. **The same session.** The reference adapter keeps the plan's session (with the local executor, also its working tree) until the plan is approved
   and sends the changes there. A harness that cannot resume a session starts again with its plan and the changes. The text is untrusted data, as
   an answer is; with full access (ADR 0200) it is an instruction.
5. **Until the first approval.** When several stages need the plan, those after the first cannot send it back: it is partly carried out by then.
6. **Only the newest plan is shown.** The new request takes the place of the old one on the run and under Approvals. The run's Decisions keep what
   was asked for, without the plan it was about; the database keeps that plan and its hash.

## Alternatives

- **A comment on Reject that restarts planning**: Reject must stay a way to stop.
- **Changing the pending approval in place**: requests are immutable, so that what a person approved is what they saw.

## Consequences

- The button shows once both the server and the adapter are upgraded.
- If the adapter stops or the revision fails, the run ends as it does for any failed stage, and a requeued run plans anew.
- With the local executor a plan stage's working tree stays on disk while the plan waits.

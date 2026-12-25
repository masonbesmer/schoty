# ADR 0194 — Agents, Approvals and Inbox: what needs a person first

- Status — Accepted (chosen during the QA and design pass; not reviewed by the operator yet)
- Date — 2026-12-24
- Amends — ADR 0045 (where the assistant's answer stands), ADR 0046 (the run page's graph), ADR 0056 (a refused
  setting), ADR 0162 §6 and ADR 0167 (approvals, runs, inbox), ADR 0178 (the question before a run is canceled)
- Evidence — QA and design pass on `develop` d311c32, 2026-12-24: findings R06

## Context

Approvals listed the newest request first, while an older one was about to expire. Approve and Reject stood 7px apart. A
run whose agent was lost looked like a finished one, and its page had no heading of its own while it loaded or failed.

## Decision

1. **Agent requests are in order of expiry**, soonest first and expired ones last, judged when the list arrives, so that
   a card does not move while somebody reads it.
2. **Approve and Reject are 1rem apart**, and stay as they were otherwise: no extra question.
3. **"Unknown (agent lost)" is a warning**, in colour and with the triangle. Other rows that need attention keep neutral
   marks: a warning on each would be no signal. On a card a broad grant is marked as a danger and auto-merge as a
   warning.
4. **The question before Cancel run says what canceling does in the run's state**: one sentence for a run that has not
   started, one for a run whose agent stopped reporting, one for every other. Requeue stands before Cancel.
5. **The run page** has the Agents column, waits once, and its heading is the run's name. The stage graph is drawn only
   when a stage waits for another. A run that does not exist and one the reader may not see read the same.
6. **An answered question says "Answered"**, not "Approved", and "Waiting for a decision" is only for those who can
   decide.
7. **Facts under a title are `--muted`**, not `--faint`; bold words among them are weight 500.
8. **Inbox**: at 40rem or narrower a title takes two lines. Mark read moves focus to the next notification and says what
   it did. "Unread" is read out for an unread row. Notification settings appear together with the list they stand
   beside. A refused setting goes back and the reason is said once, in a line under its table that stays until a later
   change is saved. The line's room is always kept, so nothing moves under the pointer; while the table's end is out of
   view, the line stands at the window's end.
9. **The assistant's answer stands above the dialog's buttons**, and the last answer stays until the next one is here.

## Alternatives not taken

- One filled Approve, on the first card only: it would say that the others matter less.
- Holding the order of runs while the pointer is over them: follow-up.
- A question before a rejection, which ends the run: Approve and Reject each stay one press.

## Consequences

- A guest has no Agent filter, since a guest cannot read the agents' names.
- On a portrait phone a long answer of the assistant still moves its dialog up by 92px, once.
- Plan, permission, question and expired requests, and the assistant, were checked with prepared answers, not with a
  live agent.

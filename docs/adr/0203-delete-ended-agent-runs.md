# ADR 0203 — Failed and canceled agent runs can be deleted

- Status — Accepted (the owner asked for it on 2026-12-26; how it works was chosen while building and is not reviewed by him yet)
- Date — 2026-12-26
- Amends — ADR 0046 (runs are never removed on their own)

## Context

A failed run could only be requeued. It stayed under "Needs attention" for good, and nothing removed a run short of purging its
project. The owner: "ability to cancel or delete failed runs".

## Decision

1. **Delete, not cancel.** A failed run has already ended, so there is nothing to cancel. `DELETE …/agent-runs/{agentRun}` removes a
   `failed` or `canceled` run for good, and 409 `agent_run_state` refuses any other. An unfinished or lost run is canceled first. A
   succeeded run stays: it is the record of the work and its approvals.
2. **Project managers only.** Contributors cancel and requeue; deleting removes other people's history.
3. **What goes and what stays.** Stages, activity, usage and approvals go with the run. Its spending stays, because budgets count the
   settled reservation, not the run. The issue and pull request are untouched, and a follow-up run loses only the reference. The audit
   log keeps `agent_run.deleted` with the run's state, issue, agent and requester.
4. **The app role still cannot delete parts of a run.** The function `delete_agent_run` removes a whole run in the transaction's
   workspace, and checks its state again. Events, usage and approvals stay append-only otherwise.
5. **Live updates.** Who may receive `agent_run.changed` is read from the run, which is gone. So the project's
   `project.agent_runs_changed` announces it to everyone who can read the project.

## Consequences

- An agent profile whose last run is deleted can be deleted again.
- A deleted run's page and old links to it say that it is not available. There is no trash and no undo; the dialog says so.
- Not open to API tokens: like the other run operations, it is outside the settings scope (ADR 0201).

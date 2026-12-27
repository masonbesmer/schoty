# ADR 0207 — Requesting changes after a merge, and a plan left in the wrong place

- Status — Accepted (the owner asked for both on 2026-12-27; how they work was chosen while building and is not reviewed by him yet)
- Date — 2026-12-27
- Amends — ADR 0199 (follow-up runs), ADR 0078 and ADR 0200 (the plan stage)

## Context

The owner wanted to "request changes to its PR from schoty" on a run whose pull request he had merged. "Fix pull request" was hidden for merged
ones, nothing said why, and its name did not say that it takes any request.

Another run failed with "the plan stage wrote no plan" although its session had written one. Without a repository of its own, a self-hosted
session starts in the checkout of `selfHosted.workspaceRepository`, but the prompt called that "a scratch directory without a repository". The
session took the directory above the checkout for it, and the Stop hook reads the plan from the checkout only.

## Decision

1. **One name: Request changes**, on the run, on the issue and beside failed CI, as for a plan (ADR 0205).
2. **After a merge** the same request (`POST …/agent-runs/{agentRun}/follow-ups`) queues a run that starts from the default branch and opens its own
   pull request. `instructions` are required, since no failed check is left to fix. The run keeps `followUpOf` and has no pull request until it opened
   one; a start approval shows the merged one with `merged: true`. The agent reads `followUp.merged` and the merged pull request, and is told to build
   on what is there. The local executor names a new branch with the end of the run's id, since the merged branch may still exist.
3. **Closed without merging** stays refused (409 `pull_request_closed`): someone decided against that work.
4. **One at a time**: a run is also busy while an unfinished follow-up of it exists, as that has no pull request yet to be recognised by.
5. **The prompt says where `.schoty/` is**: in the root of the checkout the session started in, not above it.
6. **A self-hosted plan stage that stops without its plan is asked for it once more**, in the same session. A second stop without one fails it. The
   run's activity says so.

## Alternatives

- **Looking for the plan in other directories from the Stop hook**: the hook would read files outside the session's project, and only the places guessed.
- **Pushing to the merged branch**: a squash merge leaves it with commits that conflict with the default branch.

## Consequences

- Upgrade the adapter with the server. An older adapter fails such a run ("no longer open") without touching anything.
- Schoty knows of a merge through its Git connection. Without one the run fails in the adapter, as before.
- When the earlier run is deleted (ADR 0203: failed or canceled ones) before the follow-up started, the follow-up is an ordinary run of the issue.
- Contract: `merged` on `AgentFollowUpInput`; no migration.

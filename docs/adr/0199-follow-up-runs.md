# ADR 0199 — Follow-up runs: an agent goes on with a pull request

- Status — Accepted (the owner asked for it on 2026-12-25; how it works was chosen while building and is not reviewed by him yet)
- Date — 2026-12-25
- Amends — ADR 0046 (runs), ADR 0048 and ADR 0079 (the adapter's branches, prompts and permissions)

## Context

An agent's pull request failed CI on formatting. The agent had said so itself: installing dependencies and running the checks was
denied, since the self-hosted executor allows only what `selfHosted.allow` lists in its default mode, and nothing was listed. Schoty
showed "CI failed" and offered nothing: Requeue is for failed and lost runs, and a new run starts a new branch and a second pull
request. The owner: "there is no way to deploy an agent to fix issues or tell the original agent to fix via a button".

## Decision

1. **A follow-up is a new run** of the same issue and pipeline (its published version), `POST …/agent-runs/{agentRun}/follow-ups`
   with an optional agent (default: the earlier run's) and optional instructions (8,000 characters). It passes every check of a new
   run: contributor, profile, capabilities, budgets (with the earlier run's estimate), start approval. It keeps `followUpOf`,
   `instructions` and the pull request, so it can be followed up in turn. The finished run is never reopened: its record stays.
2. **When.** The earlier run ended and opened a pull request, Schoty does not know that pull request to be merged or closed, and no
   other run is at work on it. Otherwise 409 (`agent_run_state`, `no_pull_request`, `pull_request_closed`, `run_active`).
3. **What the agent gets.** The run's pipeline carries `followUp`: the pull request, the instructions and the checks last seen
   failing. The adapter puts them in the prompt as untrusted data, says to build on the work that is there, to reproduce a failed
   check from the CI configuration, and never to weaken a check or test. A start approval shows the pull request and instructions.
4. **Where it pushes.** The adapter reads the pull request from the provider first and refuses one that is closed, from a fork, at
   another address than the run names, or on a branch no agent made (`claude/…`, or one with the issue's key; never the base or
   default branch): an agent reported that address, so it is not trusted. The self-hosted executor needs a `claude/…` branch. It
   opens no other pull request, leaves the description alone and requests no auto-merge; one requested before stays at the provider.
   The agent's final message becomes an event of the run, which also says why when nothing had to change.
5. **A fresh session, not the old one.** The original session may be gone, its adapter record expires and the local executor has
   none; the branch, the issue and the request carry what is needed. Choosing the same agent is as near as it gets to asking it again.
6. **In the web app** "Fix pull request" stands on the newest run of a pull request, on the run page, and beside "CI failed" in the
   issue's Git section. Its dialog names the failed checks; when none is known, instructions are required.
7. **Before it finishes, a code stage is asked to run what CI will run**, and to say which checks it could not run. Operators must
   allow that: `permissionMode: "auto"`, or the commands in `selfHosted.allow` (INSTALL).

## Alternatives

- **Requeue for succeeded runs**: it would overwrite the run's outcome, usage and stages.
- **Starting by itself when CI fails**: spends money without a person and can loop. An automation could queue follow-ups later.
- **Resuming the original Claude Code session**: see 5.

## Consequences

- Upgrade the adapter with the server. An adapter from before this ignores `followUp` and would open a second pull request.
- Contract: one operation, two properties on `AgentRun`, `followUp` on `AgentRunPipeline`; migration 00199 (two nullable columns).

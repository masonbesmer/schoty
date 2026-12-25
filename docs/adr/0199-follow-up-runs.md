# ADR 0199 — An agent goes on with its pull request: follow-up runs, and following CI

- Status — Accepted (the owner asked for both on 2026-12-25; how it works was chosen while building and is not reviewed by him yet)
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
7. **Following CI** ("add an option to have the original agent follow CI whenever first dispatching"): `followCi` on a new run and on
   a follow-up, off by default; a checkbox in both dialogs, shown for a new run when the project has a repository. The last stage that
   changes code stays open after its pull request. Once the list of checks holds for two reads and none is running, it either
   ends (all passed) or the adapter sends the failed checks to **the same session** (`--cloud` or `resumeHarness`), which fixes and
   pushes; at most `maxCiFixes` times (3). When it still fails, or the session changed nothing, the run fails, so that a person sees it.
   It ends without failing when the pull request is merged or closed, someone else pushes, no check shows up in 10 reads, or
   the checks take longer than `ciTimeoutSeconds` (60 minutes); the run's activity says which.
   - The adapter reads the checks through Schoty (`POST …/agent-runs/{agentRun}/ci`, with its lease): the workspace's Git connection
     has the right to read them, the adapter's token need not. It reads only repositories the profile may use in the project, and
     stores what it reads on the issue's link.
   - The run holds its lease and a place among the profile's and the adapter's concurrent runs while it waits: raise both to run more.
8. **A requeued run goes on with its own pull request** when it had opened one, instead of starting a second: runs that fail after
   their pull request are common now. Requeue is refused by the adapter once that pull request is closed; start a new run.
9. **Before it finishes, a code stage is asked to run what CI will run**, and to say which checks it could not run. Operators must
   allow that: `permissionMode: "auto"`, or the commands in `selfHosted.allow` (INSTALL).

## Alternatives

- **Requeue for succeeded runs**: it would overwrite the run's outcome, usage and stages.
- **A follow-up run queued by the server when CI fails**: needs no waiting run, but gives the work to a new session, and the owner
  asked for the original agent.
- **Resuming the original Claude Code session in a follow-up**: see 5. While a run follows CI its session is still the adapter's.
- **The adapter reads CI from the provider**: a fine-grained token would need the Checks permission on top.

## Consequences

- Upgrade the adapter with the server. An adapter from before this ignores `followUp` and would open a second pull request.
- Contract: two operations, three properties on `AgentRun`, `followUp` and `followCi` on `AgentRunPipeline`; migration 00199 (three columns).
- A Git connection with a fine-grained GitHub token without access to checks sees commit statuses only: nothing to follow for GitHub Actions.

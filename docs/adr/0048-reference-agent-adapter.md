# ADR 0048 — Reference agent adapter

- Status — Accepted
- Date — 2026-12-03

## Context

docs/16 V4-5 and gate C07 call for a reference external adapter that takes an issue to an open pull request through the agent protocol (ADR 0046) with a human merge gate. docs/08 forbids the platform from running shells, cloning repositories or executing agents, so the adapter is a separate program on the operator's machine. Issue text is untrusted, and nothing secret may reach a prompt, a log or an event.

## Decision

**Separate module and binary.** `apps/agent` is its own Go module (`schoty-agent`, Go 1.27.4, standard library only, no dependencies) and builds `bin/schoty-agent` (`make build`). It shares no code with the server binary: the V3-3 branch rules (ADR 0041) are copied from `internal/git/branch.go` into `apps/agent/branch.go` because the server package is internal to its module.

**Configuration.** One JSON file (`-config` or `SCHOTY_AGENT_CONFIG`; unknown fields refused): server URL, organization id, API token file (an `agent`-scoped token of the profile's service identity), optional profile id filter, optional CA file, poll interval (30 s), maximum concurrent runs (1), harness argv with a `{prompt}` placeholder (default `claude -p {prompt} --permission-mode acceptEdits --output-format json`), branch template (`{key}-{title}`, validated with the V3-3 rules), commit email, work directory, and repositories. A repository entry maps a Schoty repository full name (as listed in the run's pipeline snapshot, i.e. the profile's repositories in the issue's project) or, only when the snapshot lists none, an issue project key, to a local clone path, remote name, provider (`github` or `gitlab`), provider API base URL and provider token file. Secrets are read only from files. URLs must be https, or http only for loopback hosts; TLS verification is always on and a CA file adds to the system roots.

**Loop.** List `state=ready` runs (filtered by profile), claim within the semaphore, then per run: a heartbeat goroutine at the interval the claim returned; `stale_lease`, `run_not_active`, 404 or 401 on any call means the lease is lost, which kills the harness and stops all further reporting; `cancelRequested` (heartbeat or usage) kills the harness, reports the stage failed with a cancellation message and completes `canceled`. Stages run in topological order (definition order otherwise); stages that already succeeded (after a requeue) are skipped. A gated stage posts a stage approval request and polls the run's pipeline snapshot until that approval is approved (rejection or expiry ends the run). Each attempt (up to `retries` + 1) posts `running`, creates a fresh `git worktree` in the mapped clone after fetching the remote default branch (asked with `ls-remote --symref`), or the run's branch if an earlier stage pushed it, runs the harness there, and removes the worktree and local branch afterwards. Changes (uncommitted, or commits the harness made) are committed as the profile's display name with the configured email, pushed to `refs/heads/<branch>`, and the first push opens a pull request: GitHub `POST /repos/{owner}/{repo}/pulls` (an existing open one is found on 422), GitLab `POST /projects/:id/merge_requests` (found on 409), title `<KEY>: <issue title>`, body linking the issue in Schoty and stating that the agent never merges. The stage's `succeeded` event carries the pull request and a `pull_request` artifact; completion carries `outputs.pullRequest`. Events use a locally tracked sequence; a 409 `event_sequence_gap` adopts `expectedSeq` once. SIGTERM/SIGINT stop claiming, kill running harnesses, report the stage failed and complete the run `failed` so a person can requeue it.

**Harness isolation.** The harness runs in its own process group, killed (SIGKILL to the group) at the stage's `timeoutSeconds`, on cancellation, on lease loss and on shutdown; stdout and stderr are captured up to 1 MiB each. Its environment is the adapter's minus `SCHOTY_*`, `GITHUB_*`, `GH_*`, `GITLAB_*`, `GL_*`, `CI_JOB_TOKEN`, `SSH_AUTH_SOCK`, `GIT_ASKPASS`, `SSH_ASKPASS` and any variable whose value contains a loaded token, with `GIT_TERMINAL_PROMPT=0`; the adapter, not the harness, pushes. The prompt names the repository and stage, tells the harness not to commit, push, merge or open pull requests, and passes the issue key, title and Markdown description between `<UNTRUSTED_ISSUE_<random nonce>>` delimiters the text cannot forge (the nonce is removed from the text), with known secrets redacted and an instruction to treat the content as data.

**Usage.** When the harness prints Claude Code's JSON result, input tokens (including cache creation and reads), output tokens and `total_cost_usd` (rounded up to cents) are reported once per stage attempt (`usageId` `<stage>:<fence>:<attempt>`); if the server refuses the currency (the run is not in USD) the usage is resent with the cost unknown. Other harnesses report no usage.

**Logs.** Every log line goes through a redactor that removes the loaded tokens, lease secrets and common token shapes; event messages and completion errors are redacted and bounded before they are sent (the server redacts again).

**Merge gate.** The adapter has no merge code path and needs no merge permission beyond pushing a branch. The gate is the repository's branch protection (required review by a person, no direct pushes to the default branch) and a person's review in the provider. The platform never merges.

## Consequences

- Push credentials are the operator's own Git setup for the clone (SSH agent or credential helper); the provider token is used only for the pull request API and needs pull request write access.
- One branch per run: later stages build on what earlier stages pushed; a requeued run reuses the branch and finds its open pull request.
- A run whose adapter disappears stays leased until the lease expires, then becomes `unknown` (ADR 0046); the adapter never reports after it notices a lost lease.
- The run's budget currency is not exposed to agents, so cost is reported in USD first and as unknown when that is refused.
- Evidence: `make test-agent` runs the real server binary on a disposable PostgreSQL with the built adapter, a scripted harness, a local bare repository and a fake GitHub API. A live run with real Claude Code against a real repository needs operator authorization.

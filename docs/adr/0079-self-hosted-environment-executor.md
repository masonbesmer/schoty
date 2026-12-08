# ADR 0079 — Running stages in a Claude Code self-hosted environment

- Status — Accepted (operator, 2026-12-08)
- Date — 2026-12-08

## Context

The reference adapter (ADR 0048) runs the harness, `claude -p`, as a child process on the adapter's own host. The operator wants stages to run inside their Claude Code self-hosted environment (https://code.claude.com/docs/en/self-hosted-environments, read 2026-12-08). Facts from those docs that bound the design:

- A self-hosted environment is a pool of runners on the operator's hosts (`claude self-hosted-runner --environment-secret-file … --base-dir …`) that poll `api.anthropic.com` for sessions, clone the repository and run Claude Code locally. Anthropic never connects into the operator's network.
- Availability: public beta on Team and Enterprise plans, enabled by an Owner (the operator's organization is on Team). Sessions use the organization's Claude Code usage. A personal Pro or Max subscription cannot dispatch to one.
- The documented programmatic way to start a session is the CLI, from a git checkout: `claude -p "<prompt>" --environment <ccpool_…> [--ref <branch>] --output-format json`, which prints `{"ok":true,"session_id":…,"url":…}` and exits (Claude Code 2.1.224 or later). A follow-up message is `claude -p "<message>" --cloud <session_id>`. Both authenticate with a person's claude.ai OAuth login; API keys are refused and the login's scope lasts at most 30 days. No service-account path, session-status API or webhook is documented.
- In CLI-dispatched sessions, claude.ai connectors and account skills are not delivered. MCP servers and skills come from the runner image (user scope), the runner host's `.claude.json`, and the repository (`.mcp.json`, `.claude/skills`, `.claude/settings.json`).
- The runner offers lifecycle hooks (`--hooks-dir`: `checkout`, `command`, `post-session`), an `--exec-path` wrapper around the Claude Code binary (where flags such as `--permission-mode auto` or `--allowed-tools` can be pinned), Claude Code hooks from the image settings (a `Stop` hook receives `last_assistant_message`), `--kill-session-after-min` and `--capacity`.

## Decision

**Executor choice.** The adapter config gains `executor`: `local` (default, ADR 0048 unchanged) or `self_hosted` with `environment` (the `ccpool_…` id) and `callbackListen` (address of the adapter's callback listener, reachable from the runner hosts only). The adapter keeps every Schoty-side duty: listing, claiming, heartbeats, events, usage, approvals (ADR 0077, 0078), completion and opening pull requests. Only the harness call moves to the environment.

**Dispatch.** For a stage, the adapter runs `claude -p {prompt} --environment {environment} --ref {base} --output-format json` with the mapped clone as its working directory (the repository is detected from its `origin`), as the OS user whose claude.ai login dispatches. `{prompt}` is the ADR 0048 prompt plus a run handle (a random 128-bit id, not a secret) and the branch to push, `claude/<template result>`, since runners should be limited to pushing `claude/*` refs. Non-code stages (ADR 0078 `workspace: none`) dispatch from a configured workspace repository clone (`workspaceRepository`), because dispatch needs a checkout; the prompt says not to push. A dispatch that prints `ok: false` or exits non-zero fails the attempt with the redacted error. The adapter stores the session id and URL in the stage's events, so the run page links to the session.

**Results come back by callback.** The runner image carries a Claude Code `Stop` hook and the runner a `post-session` hook (both shipped in `apps/agent/selfhosted/`). On each stop they POST to the adapter's callback listener: the session id, the run handle, `last_assistant_message`, the pushed branch, and the contents of `.schoty/question.md` or `.schoty/plan.json` when present (read with the ADR 0077 file rules). The callback authenticates with the session's identity token, `CLAUDE_CODE_SESSION_ACCESS_TOKEN`, which hooks and the `--exec-path` wrapper inherit (docs identity page). The adapter verifies it with the standard library: strip the `sk-ant-cc-` prefix (refuse without it), check the ES256 signature against `https://api.anthropic.com/v1/code/.well-known/jwks.json` by `kid` (cached 5 minutes, refetched once on an unknown `kid`), then `iss` = `ccr`, `aud` contains the configured `ccpool_…`, `ccr:role` = `session_worker`, `exp` in the future, `ccr:session_id` = a session this adapter dispatched and not yet finished, and `act.sub` = the `user:` id of the dispatching login. Anything else is refused (401) and logged without the token. The token proves the session, not the process inside it: any code the session runs can present it, so a callback is trusted exactly as much as the session's output (its question, plan and branch are untrusted text, as today). Tokens last 4 hours by default and at most 8; a stop after the token expired fails verification, so stage timeouts above 4 hours are refused for this executor until a longer-running session is shown to receive a fresh token.

**Mapping to the protocol.**
- A stop with a question raises the ADR 0077 approval; the answer is sent with `claude -p {answer} --cloud {session_id}` (the answer wrapped as untrusted text), and the next stop continues the stage.
- A stop with a plan raises the ADR 0078 plan approval; approval is sent as a follow-up message telling the session to execute.
- A final stop with a pushed branch makes the adapter open the pull request with its provider token, which never enters the environment.
- Usage: the session's cost is charged to the organization and is not reported by the callback, so the adapter reports tokens and cost as unknown; a money budget treats that as a breach (ADR 0046). Agents in this mode should have no money budget; usage is tracked in the Claude organization's own usage reports.

**Waiting and timeouts.** The stage's `timeoutSeconds` bounds the time between dispatch (or a follow-up) and the next stop; past it the stage fails with "no result from the self-hosted session", and the session URL stays on the run page. Cancellation, lease loss and shutdown cannot stop a session (no documented stop API): the adapter reports the stage `canceled` or failed with "the session may still be running", and the operator's `--kill-session-after-min` on the runners is the backstop. This is the uncertainty docs/08 already allows for external execution.

**Permissions and tools inside the session.** The runner's `--exec-path` wrapper (shipped with the hooks) asks the adapter's callback listener, authenticated the same way, for the session's settings by session id. It gets the permission flags for the stage: for ADR 0078 autonomous stages `--allowed-tools` from the approved grants within the operator's ceiling; for code stages the operator's configured mode (`acceptEdits` plus an allow list by default, `auto` if configured). It also gets a per-session `--mcp-config` holding the ADR 0078 run token for the Schoty MCP. MCP servers and skills otherwise come only from the runner image and the repository: install the ones agents need into the image with `claude mcp add --scope user` and its skills directory. claude.ai connectors and account skills are not available in these sessions.

**Authentication upkeep.** The dispatching login expires after at most 30 days; a dispatch failing for authentication fails the attempt with "the dispatcher's Claude login expired" and the adapter logs it on every later dispatch until someone logs in again. A machine identity is not available; revisit if Anthropic documents one.

## Alternatives

- **Undocumented session-creation HTTP endpoints**: they could change without notice; only the environment create and delete calls are shown, and they need an Owner token.
- **Running `schoty-agent` inside a session**: sessions are per task and cannot hold a lease across tasks.
- **Keeping `local` only**: works with a personal subscription, but not inside the operator's environment.

## Consequences

- `self_hosted` needs a Team or Enterprise organization with self-hosted environments enabled, and a person's claude.ai login on the adapter's host, renewed at least monthly. A personal Max plan keeps using `local`.
- Git work, credentials for pushing, MCP servers and skills live on the runners; the adapter host needs only the clones (for dispatch), the Schoty token and the provider token.
- Cancellation is best-effort and usage cost is unknown in this mode.
- Contract changes: none on the server; adapter config (`executor`, `environment`, `callbackListen`, `workspaceRepository`), the hook and wrapper scripts with their tests, and INSTALL documentation for building the runner image. Before implementation, confirm on the operator's environment: a dispatch from the adapter host, the Stop and `post-session` hooks reaching the callback with a verifiable token, and a `--cloud` follow-up to a session the runner released while idle (documented to resume on a fresh runner). The organization policy `allow_remote_sessions` must be on for `--cloud`.

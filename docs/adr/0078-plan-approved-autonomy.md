# ADR 0078 — Plan-approved autonomy for non-code stages

- Status — Accepted (operator, 2026-12-08)
- Date — 2026-12-08

## Context

Operator requirement (2026-12-08): "For non-code changes, agents should be able to conduct all actions autonomously, after a plan is manually approved." Non-code work is work whose result is not a branch: triage, writing or reorganizing issues, comments and transitions in Schoty, research, and calls to other tools the runner's Claude Code has (MCP servers such as deployment or mail tools).

Today the reference adapter (ADR 0048) needs a repository for every stage and ends in a pull request; headless Claude Code cannot show permission prompts, so anything outside its allow list is refused; and docs/08 requires explicit human approval for privileged or external side effects. ADR 0077 adds questions and answers through approvals. This ADR adds a plan that a person approves once, after which the agent acts without further prompts inside what the plan declared.

## Decision

**Stage workspace.** A pipeline stage gains `workspace`: `repository` (default; today's behavior: worktree, branch, pull request, human merge) or `none`. For `none` the adapter gives the harness an empty scratch directory per run (removed at run end), runs no git, pushes nothing and opens no pull request; the stage's results are its Schoty writes, its tool calls and its declared outputs. Validation: a `none` stage may not declare a `pull_request` output; a run whose stages are all `none` needs no repository in the profile.

**Plan stage.** A stage gains `plan: true` (at most one per pipeline, and it needs no other stage). It runs read-only: the adapter runs `planHarness` (default `claude -p {prompt} {resume} --allowedTools {allowed} --output-format json`) in Claude Code's default permission mode, where headless Claude Code refuses any tool outside the allow list without a prompt. The allow list is `WebSearch`, `WebFetch`, writes to `.schoty/plan.json` and `.schoty/question.md` only, and the read-only tools the operator lists (`autonomy.planTools`, e.g. read-only MCP tools). Reading and searching the working directory needs no rule; an explicit `Read` rule would widen reads beyond it. Plan mode (`--permission-mode plan`) is not used because it cannot write the plan file. The prompt asks for `.schoty/plan.json`, read with the ADR 0077 file rules (no symlinks, regular file, at most 32 KiB):

```json
{"summary": "…", "steps": ["…"],
 "grants": [{"tool": "mcp__schoty__update_issue", "why": "…"},
            {"tool": "Bash", "pattern": "gh issue list:*", "why": "…"}]}
```

At most 50 steps and 50 grants; `tool` is a Claude Code tool name or `mcp__<server>__<tool>`, `pattern` the tool's allow-rule argument, which may not contain parentheses, commas, semicolons, `&`, `|`, backticks, `$`, `<`, `>` or a line break, so it stays one rule and cannot chain shell commands (checked by the server and again by the adapter). The plan travels as the payload of the plan approval below, which stores it immutably (redacted like every agent string); there is no separate output type.

**Plan approval.** A gated stage that needs a plan stage requests an approval of the new kind `plan` instead of `stage`; its immutable payload is the plan, so its `payloadHash` pins exactly what was approved. The Approvals page and iOS show the summary, steps and each grant with its reason; grants that amount to full autonomy (`Bash` without a pattern, a pattern of `*`, any write tool of an MCP server as a whole with `mcp__<server>__*`) are marked as broad. Approve starts the stage; reject fails the run with the reason (a person can edit the issue and requeue). Who may decide and expiry are ADR 0046's.

**Autonomous execution.** A `none` stage after an approved plan runs without prompts within the grants. The adapter runs `autonomousHarness` (default `claude -p {prompt} {resume} --allowedTools {allowed} --mcp-config {mcpConfig} {permissionPrompt} --output-format json`, in the default permission mode) with the allow list built from the approved grants intersected with the operator's ceiling in its config (`autonomy.allow`, Claude Code allow-rule syntax; a ceiling rule allows the same rule, a bare tool allows any pattern of it, `mcp__<server>` or `mcp__<server>__*` allows that server's tools, and `<prefix>:*` allows longer command prefixes; a grant outside the ceiling is dropped and logged as an event), plus writing `.schoty/question.md`. `{allowed}` becomes one argument per rule and `{resume}` becomes `--resume <session>` when continuing after an answer, or nothing; as in ADR 0077, `planHarness` and `autonomousHarness` default only when `harness` is the default. The plan travels to the gate in memory: a stage that needs a plan written under an earlier claim fails ("requeue the run"). It never uses `bypassPermissions` or `--dangerously-skip-permissions` for these stages, because both ignore the plan. An action outside the allow list is refused by default (`autonomy.outOfPlan: "deny"`); with `"ask"` the adapter passes Claude Code `--permission-prompt-tool mcp__schoty_agent__permission` (the `{permissionPrompt}` placeholder), a stdio MCP server that is the adapter's own binary (`schoty-agent permission-prompt <socket>`, listed in the run's MCP config) forwarding each call over a Unix socket in a private directory to the run's execution, which raises an approval of the new kind `permission` (tool, input, redacted) for the running stage and waits for it like an ADR 0077 question; approving allows that one call, rejecting denies that one call and the stage goes on (it does not fail the run). Repository stages keep today's rules: autonomy ends at the pull request, and merging stays a person's review under branch protection.

**Run tokens: Schoty writes are enforced by the server.** After the plan approval, the adapter calls `POST /orgs/{org}/agent-runs/{run}/run-token` (fence and lease secret; 409 `plan_not_approved` before). The server issues a token with the `mcp` scope plus `issues:read` and, when the plan grants a Schoty write tool, `issues:write`, valid only for the MCP endpoint (the REST API refuses it), only in the run's project, only for the Schoty MCP tools the plan grants (`mcp__schoty__<tool>`; `mcp__schoty__*` grants them all), and only while the run holds that claim: every request checks the run is active with the same fence, so lease loss, cancellation or completion end it at once. Writes made with it are audited with the run id and the plan's hash. The adapter writes it into a per-run `--mcp-config` file in its work directory (mode 0600, outside the scratch directory), never into the harness environment.

**Other tools are enforced by the runner only.** For MCP servers and tools outside Schoty, the allow list on the runner is the only control; a harness running as the adapter's user can reach those servers' credentials directly. The documented setup for autonomous stages is the container harness of ADR 0048 with the needed MCP servers configured inside it and a restrictive network policy.

## Alternatives

- **`bypassPermissions` after approval**: simplest, but the plan would bind nothing; the approval would be of text, not of actions.
- **Claude Code's auto mode**: a model decides what is safe; the decision is not tied to what a person approved and cannot be audited against it.
- **Prompt for every write**: what the operator asked not to do.

## Consequences

- A person approves once per run, seeing which tools the agent may use; the run page shows the approved plan, its approver and every action reported against it.
- Schoty-side writes cannot exceed the plan, whatever the harness does; other tools are bounded only as well as the runner is isolated.
- A broad grant is full autonomy for that tool; the approval screen says so, and the operator's ceiling caps what any plan can grant.
- Contract changes: pipeline `workspace` and `plan` fields (also in the web pipeline editor), approval kinds `plan` and `permission`, the run-token route and its token binding (migration), web and iOS approval screens, adapter config (`planHarness`, `autonomousHarness`, `autonomy.allow`, `autonomy.planTools`, `autonomy.outOfPlan`) and its `permission-prompt` subcommand. Depends on ADR 0077 for the waiting and approval plumbing. Tests: a plan that grants one Schoty write and is approved, then the write succeeds and an ungranted write is refused by the server; a run token used after completion (401); a grant outside the ceiling dropped; an out-of-plan call denied, and with `ask` approved and rejected.

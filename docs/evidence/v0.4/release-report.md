# Schoty v0.4.0 — release report

Date: 2026-12-03. Prepared by Claude Code for operator review (docs/16-v0.4.md, task V4-8). Built by a lead agent with one implementer subagent per task and a separate reviewer subagent per slice, per docs/13.

**Verdict: v0.4 acceptance passed (C01–C09), with one gap.** The issue-to-PR demonstration (C07) ran end to end against a fake GitHub API and a local bare repository with a scripted harness. A live run with real Claude Code and a real GitHub repository needs operator authorization and has not been done. All release commands below exit 0 on `release/0.4.0`. Pushing, the pull request into `main`, and the `v0.4.0` tag wait for operator authorization.

## Scope delivered

| Task | Delivered | Merge |
|---|---|---|
| V4-1 Service identities, API tokens | `users.kind`, service identities with ordinary grants, org-bound scoped `schoty_pat_` tokens (hashed, revocable, audited), deny-by-default token route table, automation `runAs` (ADR 0044) | `9546826` |
| V4-2 Model providers, budgets, AI assist | OpenAI, Anthropic, Gemini, Ollama, OpenAI-compatible adapters; sealed keys; `SCHOTY_AI_PRIVATE_HOSTS`; atomic multi-scope budget reservations; summary and subtask suggestions with field disclosure (ADR 0045) | `87c306d` |
| V4-3 Agents, pipelines, runs, approvals | Agent profiles, versioned pipeline DAGs, docs/08 run lifecycle with leases, heartbeats, fencing, monotonic events, usage, approvals, lease-expiry job, automation `agent.queue` (ADR 0046) | `139b9bb` |
| V4-4 MCP | Streamable HTTP `/mcp` (go-sdk v1.9.0), 12 tools incl. `heartbeat_agent_run`, token scopes per tool, session caps and rate limits (ADR 0047) | `331ad4f` |
| V4-5 Reference adapter | `apps/agent` (`schoty-agent`, separate stdlib-only module): claim, heartbeat, harness per stage in a git worktree, push, open PR, report, never merge (ADR 0048) | `38b13ab` |
| V4-6 Web | Agents dashboard (runs, stage graph, events, usage, approvals, cancel/requeue), approvals badge, pipeline graph preview, `runAs` selection | `63cc308` |
| V4-7 iOS | Approvals list, agent runs on issue detail with PR link and cancel, summarize | `e9d06da` |
| Reviews | Per-slice reviews (V4-1, V4-2, V4-3, V4-4) and the V4-8 release review: all findings fixed | `3c5dd1c`, `3a15dc8`, `d0aa042` |

## Build identity

| Item | Value |
|---|---|
| Branch | `release/0.4.0` from `develop` at `d0aa042`, plus `f966aa6` (adapter added to `make scan`, plan note) and this report |
| Migration range | `00001` … `00034` (v0.4 adds 00029–00034) |
| New dependencies | `github.com/modelcontextprotocol/go-sdk` v1.9.0, `github.com/google/jsonschema-go` v0.4.3 (pinned) |
| New binary | `bin/schoty-agent` (`make build`) |

## Test commands

| Command | Exit | Result |
|---|---|---|
| `make verify` | 0 | check-generated, lint, unit, contract, integration (252 test and subtest results passed, 0 failed, 0 skipped), `make test-agent` (adapter unit + 3 integration journeys), browser E2E 30 passed, iOS build and suite (31 passed, 0 failed, 19 skipped without a server), build |
| `make test-ios-product` | 0 | iPhone Duo simulator, iOS 27.2: 46 passed, 0 failed, 4 skipped (GitHub fixture token, LAN TLS, two manual posture tours); web/iOS editor round trip 3/3 |
| `SCHOTY_UPGRADE_FROM=v0.3.0 make test-upgrade` | 0 | v0.3.0 tree (schema 28) → this tree (schema 34); old image refuses the new schema; old backup restores into a new install |
| `make compose-smoke` | 0 | fresh install |
| `make test-restore` | 0 | backup, verify, clean-instance restore |
| `make scan` | 0 | govulncheck (server and adapter) and pnpm audit: no known vulnerabilities |

Earlier during the slices (recorded in STATUS): `make test-ollama-live` 0 (gemma3:12b, summary and 10 subtasks), `make test-mcp-client` 0 (Claude Code listed the tools and read an issue through `/mcp`).

## Acceptance

| Gate | Evidence |
|---|---|
| C01 Service identities | `TestServiceIdentitiesAndTokens`, `TestAutomationRunAs`, token table unit test, e2e journey |
| C02 Model providers | `internal/ai` protocol tests, `TestAIAssist…` integration, e2e summary journey, `make test-ollama-live` |
| C03 Budgets | concurrent reservation test (20 against room for 10 → 10), settlement, unknown cost, breach, currency checks, expiry job |
| C04 Agent protocol | `TestAgentRuns…`, `TestAgentRunReviewFixes`, state machine and pipeline unit tests, adapter cancel and lease-lost journeys |
| C05 Approvals | approval gate, expiry, rejection, agent cannot decide, requeue cancels stale approvals; web and iOS approve |
| C06 MCP | `TestMCPServer`, `TestMCPAgentProtocol`, `TestMCPSessionLimits`, `make test-mcp-client` (Claude Code) |
| C07 Issue-to-PR | `make test-agent` issue → branch pushed → PR opened → PR link on the issue → run succeeded, never merged. **Live demonstration pending operator authorization.** |
| C08 Dashboard and clients | web journeys with axe (dashboard, run, approvals, pipelines, settings), `V04UITests` (4) |
| C09 Regression | `make verify`, `make test-ios-product`, upgrade, smoke, restore |

## Security review

Per-slice reviews and the release review found 0 critical issues in total. The release review (V4-8) found 1 high (a harness could repoint the worktree's `.git` and run code through the adapter's later git commands), 2 medium (run currency bypassing money budgets; automation loops through agent runs) and 8 low; all fixed with regression tests (STATUS "V4-8 — security review").

## Remaining defects and notes

- C07 has no live evidence yet. The STATUS V4-5 entry has the exact configuration and command; it needs a repository the operator chooses, a token with push and pull-request rights, and approval to let Claude Code run there.
- A harness running as the same OS user as the adapter can read the adapter's token files; INSTALL recommends a separate user or a container (`{worktree}` placeholder).
- MCP sessions and rate limits are per process; several replicas would need sticky routing.
- iOS remains simulator-verified for v0.4 screens; no device run.
- Earlier notes still apply: no live GitLab evidence (v0.3), and `v0.1.0`-tagged (Atlas) installs need a rename before upgrading.

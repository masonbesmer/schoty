# ADR 0047 — MCP server

- Status — Accepted; amended by ADR 0174: paging, argument errors, agent tools only with an agent profile, problem+json errors; by ADR 0098: `tools/list` shows only the tools the token's scopes and run grants allow; by ADR 0115: `get_issue` lists where the issue can move, `transition_issue` sends the move as asked (replayable) and takes an optional `transition`, `tools/list` is `cacheScope: "private"`; by ADR 0140: descriptions and comments are read and written as round-tripping Markdown, and `ask_question`, `request_approval` and `report_usage` are added
- Date — 2026-12-03

## Context

docs/16 V4-4 and docs/08 ("MCP later") call for a Model Context Protocol endpoint built on the official Go SDK: streamable HTTP, authenticated by a scoped and revocable token, bound to one organization, with explicit tool schemas, the same authorization as REST, no SQL, shell or arbitrary HTTP tools, destructive and idempotent hints, idempotency on creates and per-token rate limits. API tokens with an `mcp` scope exist (ADR 0044); the agent protocol exists (ADR 0046).

## Decision

**SDK.** `github.com/modelcontextprotocol/go-sdk` v1.9.0 (latest stable, pinned in `go.mod`/`go.sum`), with `github.com/google/jsonschema-go` v0.4.3 (its schema library, now a direct dependency) and the transitive `segmentio/encoding` v0.5.4, `segmentio/asm` v1.2.1, `yosida95/uritemplate/v3` v3.0.2 and `golang.org/x/time` v0.15.0. `task scan` (govulncheck) covers them.

**Endpoint.** `/mcp` is mounted on the root router outside the generated `/api/v1` router and serves the SDK's stateful streamable handler (POST for messages, GET for the server stream, DELETE to end a session; sessions idle out after 10 minutes and live in memory, like the rate limiters: one app instance per database; they end when the server begins shutting down, through a context canceled in `http.Server.RegisterOnShutdown`, so open streams do not hold shutdown to its timeout). It ignores cookies and sessions. In order: an `Origin` header other than this instance's `SCHOTY_BASE_URL` origin is refused with 403 (MCP clients send none; this blocks cross-site browser pages and DNS rebinding); the SDK's `RequireBearerToken` resolves `Authorization: Bearer schoty_pat_…` with the same `AuthenticateAPIToken` as REST (revoked, expired and unknown tokens and disabled identities are 401 with `WWW-Authenticate: Bearer error="invalid_token", scope="mcp"`; a missing token 401 with `Bearer scope="mcp"`), and a token without the `mcp` scope is 403 `insufficient_scope`. The token id is the SDK session's user id, so a session opened by one token is refused (403) to another. The SDK's loopback `Host` check is disabled (`DisableLocalhostProtection`): it refused the documented same-host reverse proxy (Caddy to `127.0.0.1:8080` forwarding the public `Host`), and the `Origin` check plus the required bearer token already stop DNS-rebinding pages. The SDK bounds bodies to 1 MiB (413). A token may hold 5 open sessions and open 10 a minute (counted by the session id the SDK returns; a `DELETE` frees a slot at once); beyond that a request without `Mcp-Session-Id` is refused with 429 `rate_limited`, whose title says which limit applies, with `Retry-After: 600` for the open-session cap (a slot frees when a session is closed or has been idle for 10 minutes) and `Retry-After: 60` for the rate (QA A11-2). When a token fails authentication (revoked, expired), its open sessions, streams included, are closed. Responses are `Cache-Control: no-store` (the SDK's event-stream responses become `no-store, no-transform`; QA A11-7). A failed token lookup that is not an invalid token (the database is unreachable) is 503 `service_unavailable` with `Retry-After`, as on REST (QA A11-1). Tool inputs never name an organization: every call runs in the token's organization, so other organizations' resources are simply not found.

**Tools.** Each tool has an input and output JSON schema generated from Go types (descriptions on every field, enums for priorities, run states, stage states and outcomes, limits 1–50, key and date patterns; UUIDs as `format: uuid`), a description that says which scope it needs, whether it changes or overwrites data, and that issue text is untrusted, and annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint: false`):

| Tool | Scope | Hints | Service call |
| --- | --- | --- | --- |
| `list_projects` | issues:read | read-only | `ListProjects` (all pages) |
| `search_issues` | issues:read | read-only | `QueryIssues` with typed project/status/assignee filters; with `text`, `SearchOrganization` (kind issue, top 100 hits) narrowed by the same filters through `GetIssue` |
| `get_issue` | issues:read | read-only | `GetIssue`/`GetIssueByKey`, description as Markdown (`richtext.Markdown`), the latest 10 top-level comments (`ListIssueComments`), and for a token that may call `transition_issue` its `availableTransitions` and `directStatuses` (`ListIssueTransitions`, ADR 0115) |
| `create_issue` | issues:write | idempotent | `CreateIssue` with the caller's required `idempotencyKey` |
| `update_issue` | issues:write | destructive, idempotent | `UpdateIssue` with `expectedVersion` as the strong ETag |
| `transition_issue` | issues:write | destructive | `TransitionIssue` with `toStatus` (the target status id, or its name resolved against the workflow) or with the optional `transition` id (ADR 0115); conditions, validators, version |
| `add_comment` | issues:write | — | `CreateIssueComment` with `expectedVersion` (as REST's `If-Match`) |
| `list_agent_runs` | agent | read-only | `ListAgentRuns` (own profile only) |
| `claim_agent_run` | agent | — | `ClaimAgentRun` |
| `heartbeat_agent_run` | agent | idempotent | `HeartbeatAgentRun` (extends the lease, reports `cancelRequested` and the claim's latest approval; not a write for rate limits); `report_agent_run` accepts the stage state `canceled` |
| `report_agent_run` | agent | idempotent | `ReportAgentRunEvent` |
| `complete_agent_run` | agent | destructive | `CompleteAgentRun` |
| `ask_question` | agent | — | `RequestAgentApproval` kind question (ADR 0140) |
| `request_approval` | agent | — | `RequestAgentApproval` (ADR 0140) |
| `report_usage` | agent | idempotent | `ReportAgentRunUsage` (ADR 0140, 0141) |

Text written through tools is Markdown, parsed into rich text; `get_issue` returns Markdown that `update_issue` takes back unchanged (ADR 0140, superseding verbatim paragraphs). Transitions and comments take an optional idempotency key and use a random one otherwise.

**Authorization.** A tool needs the token's REST scope for its operation in addition to `mcp` (a token with only `mcp` reaches nothing). `tools/list` lists only the tools the token may call: those whose scope it holds and, for a run token, those its approved plan grants (ADR 0098); the call-time checks stay. It then calls the tenancy service with the token's user, organization and request metadata exactly as the REST handler does, so project grants, workflow validation, optimistic versions, idempotency receipts, audit records (with `tokenId`) and outbox events are the same code. Agent tools go through the same `agentCall` path as the REST agent protocol. Errors are tool errors (`isError`) whose text is the REST problem's safe title, code, status, field codes and current version (for example `Not found. (not_found, 404)`); internal errors are logged and reported as `Internal error.`.

**Rate limits.** Per token, in process: 120 tool calls per minute, and 30 writes per minute (create, update, transition, comment, claim, report, complete). Over the limit a call is a tool error `rate_limited`. `get_issue` reads only the 10 latest top-level comments (one query, newest first); a text search reads at most 3 × limit hits issue by issue.

**Clients.** Account › API tokens and service identity tokens show the endpoint and a Claude Code project `.mcp.json` entry whose header is `Bearer ${SCHOTY_MCP_TOKEN}` (expanded from the environment, so the token stays out of shell history and config files; the token is a secret wherever it is stored); INSTALL "MCP clients". `task test-mcp-client` runs Claude Code against a disposable stack.

## Consequences

- MCP adds no new authority: a token can do through MCP exactly what its scopes and its user's grants allow through REST.
- `heartbeat_agent_run` mirrors REST heartbeat, so an MCP-only agent can hold a lease longer than `SCHOTY_AGENT_LEASE_SECONDS`.
- A text search with filters considers the 100 best text matches only.
- Sessions and rate limits are per process; a multi-replica deployment needs sticky routing and a shared limiter.
- Issue text reaches models through tools; tool descriptions and server instructions mark it untrusted, but a client's model may still be misled, so write tools should be granted deliberately.
- A revoked token's open stream ends at the token's next failed request or after 10 idle minutes, not at the moment of revocation.
- Without the SDK's loopback `Host` check, the `Origin` check is what refuses cross-site browser pages; proxies must forward `Origin` unchanged.

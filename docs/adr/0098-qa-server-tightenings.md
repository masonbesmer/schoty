# ADR 0098 — Server tightenings from the 2026-12-14 QA run

- Status — Proposed
- Date — 2026-12-14
- Amends — ADR 0052 (publication PUT), ADR 0047 (MCP `tools/list`)

## Context

The pre-production QA run of 2026-12-14 left a set of server findings that were by design under the ADRs of the time but that the owner decided to change (docs/evidence/v2.1/qa-2026-12-14/proposals.md). Each section below names its finding and the option chosen; each keeps the existing behaviour for clients that already do the right thing.

## Decision

1. **A publication's `active` is required on PUT (A10-6, option a).** `PUT …/publications/{publication}` takes `PublicationUpdate`: `PublicationInput` with `active` required. A body without it is 422 `invalid_publication` with an `active` field error (`required`), checked after sign-in and before the publication is read, and nothing changes. Create keeps `PublicationInput`, where `active` still defaults to true. Before, an omitted `active` meant true, so a rename that left it out republished a revoked board (with recent authentication); a revoked public link must not come back by accident. The Go type keeps `active` a pointer (`x-go-type: "*bool"`, ignored by the TypeScript and Swift generators) so the server can tell a missing value from `false`.
2. **MCP `tools/list` shows only callable tools (A11-8, option a).** A receiving middleware filters the SDK's `tools/list` result by the token: a tool is listed when the token holds the REST scope the tool needs and, for a run token, when its approved plan grants it (or grants `*`, ADR 0078). Each tool's scope is declared once where it is registered and read by both the list filter and the call-time check, which stays: a call outside the token's scopes or grants is still refused (`insufficient_scope`, `tool_not_granted`). A token's scopes and a run token's grants never change, so a session's list stays correct for its lifetime, and no `tools/list_changed` notification is needed. An `mcp`-only token lists no tools.

## Consequences

- API clients that PUT a publication without `active` now get 422. The web always sends it; the frozen iOS app has no publication screens (docs/IOS-DEBT.md).
- MCP clients see fewer tools on narrowly scoped tokens; `deploy/test-mcp-client.sh` expects the three read tools for its `mcp` + `issues:read` token.

# ADR 0098 — Server tightenings from the 2026-12-14 QA run

- Status — Proposed
- Date — 2026-12-14
- Amends — ADR 0052 (publication PUT), ADR 0047 (MCP `tools/list`), ADR 0066 (an administrator's own factors), ADR 0054 (audit actor names)

## Context

The pre-production QA run of 2026-12-14 left a set of server findings that were by design under the ADRs of the time but that the owner decided to change (docs/evidence/v2.1/qa-2026-12-14/proposals.md). Each section below names its finding and the option chosen; each keeps the existing behaviour for clients that already do the right thing.

## Decision

1. **A publication's `active` is required on PUT (A10-6, option a).** `PUT …/publications/{publication}` takes `PublicationUpdate`: `PublicationInput` with `active` required. A body without it is 422 `invalid_publication` with an `active` field error (`required`), checked after sign-in and before the publication is read, and nothing changes. Create keeps `PublicationInput`, where `active` still defaults to true. Before, an omitted `active` meant true, so a rename that left it out republished a revoked board (with recent authentication); a revoked public link must not come back by accident. The Go type keeps `active` a pointer (`x-go-type: "*bool"`, ignored by the TypeScript and Swift generators) so the server can tell a missing value from `false`.
2. **MCP `tools/list` shows only callable tools (A11-8, option a).** A receiving middleware filters the SDK's `tools/list` result by the token: a tool is listed when the token holds the REST scope the tool needs and, for a run token, when its approved plan grants it (or grants `*`, ADR 0078). Each tool's scope is declared once where it is registered and read by both the list filter and the call-time check, which stays: a call outside the token's scopes or grants is still refused (`insufficient_scope`, `tool_not_granted`). A token's scopes and a run token's grants never change, so a session's list stays correct for its lifetime, and no `tools/list_changed` notification is needed. An `mcp`-only token lists no tools.
3. **An administrator's own factors need a second-factor session (A02-6, option a).** `DELETE /admin/users/{user}/two-factor` and `PUT /admin/users/{user}/password` on the caller's own account follow ADR 0066's factor-change rule: when the account has a TOTP factor or a passkey, the session must have signed in with a second factor, else 403 `second_factor_required` (the title ADR 0066 uses) and nothing changes. Before, a stolen administrator password plus recent authentication could clear the administrator's factors, enroll a new one as the "first" and so satisfy every workspace's two-factor policy. Acting on another person's account is unchanged. An account without a factor is unaffected (its password already is everything). A sole administrator who lost every factor still has the operator's database procedure (ADR 0066).
4. **Workspace audit names instance administrators (A16-1, option b, naming only).** Instance administrators keep the powers ADR 0081/0082 give them in a workspace they have not joined (deleting it, deleting, undeleting and listing deleted projects). The workspace audit log (`GET …/audit-events`) now names the actor while they are a member of the workspace or an instance administrator; a named actor who is an instance administrator and not a member carries the new optional `actorInstanceAdmin: true`, and Settings › Audit log shows "Instance administrator" under the name. Owners and admins of the workspace so learn who acted. The rule reads the current state: an actor who is neither a member nor an administrator any more is shown by id only, as before. The notification to the workspace owners that the proposal also mentioned is not part of this decision (the owner chose naming only).

## Consequences

- API clients that PUT a publication without `active` now get 422. The web always sends it; the frozen iOS app has no publication screens (docs/IOS-DEBT.md).
- MCP clients see fewer tools on narrowly scoped tokens; `deploy/test-mcp-client.sh` expects the three read tools for its `mcp` + `issues:read` token.
- Workspace owners and admins see instance administrators' names in their audit log; clients that ignore `actorInstanceAdmin` show the name without the mark.
- An administrator who wants to reset their own second factor signs in with it first; the web shows the problem's title.

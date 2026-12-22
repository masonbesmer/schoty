# ADR 0174 — How the API reads a request and refuses it

- Status — Accepted
- Date — 2026-12-22
- Amends — ADR 0042 (releases), ADR 0052 (public boards), ADR 0046 and ADR 0167 (agent runs), ADR 0047 (MCP server),
  ADR 0111 (activity), ADR 0140
  (Markdown round trip), docs/03-security.md "Order of checks"
- QA — f275947 findings P17-001, P25-002 to P25-007, P25-011 to P25-015, P26-001 to P26-009, P26-013, P08-001, P21-003,
  P23-001, P23-024, P13-001, P04-002, P11-002

## Decision

1. **Order.** Caller (401), workspace (404), a request that can be read (400, 413, 415), project (404) and role (403),
   recent sign-in (403 `recent_auth_required`). Values (422) are checked before or after the role, as the operation has
   it. A request the generated code cannot read is answered for the caller first
   (`request_input.go`), and `recent_auth.go` maps each operation that needs a recent sign-in to the permission behind it,
   so someone who may not act is told so instead of being asked for a password. That map only words a refusal: every
   operation still checks membership, role and recent sign-in itself. The contract marks these operations `x-recent-auth`;
   a unit test keeps the two and the list of public operations in step. Revoking an instance invitation now needs a recent
   sign-in like every other instance change (ADR 0081). Publications check the role before the instance's public-boards
   setting (ADR 0052): 403 for someone who could never publish, 409 for someone who could.
2. **What is wrong is named.** A malformed parameter or property comes back in `fieldErrors` by its path
   (`milestoneId.value`) with what it takes. Problem titles name their own subject, not "the issue fields".
3. **Bodies.** A JSON operation refuses a body sent as another media type (415); one without a Content-Type is still read.
   Properties the contract does not have are refused (400), named by path and never with their value, and so are properties
   sent twice in one object and anything after the JSON value. Ignoring them did something else than what was asked: a
   misspelled filter returned every issue, and a wrong key inside a wrapper cleared the field. Names count in their exact
   spelling, though Go would read `Title` as `title`. Objects the contract leaves open (`additionalProperties`) stay open.
   Query parameters follow the same rule, except on the OAuth and OpenID Connect redirects, whose senders add their own
   (RFC 6749). What an operation takes is read from the generated code, so the contract is the only list
   (`checkInput`). Webhook deliveries are not operations of the contract and are not checked.
4. **Limits.** Operations with a rate limit declare 429 with `Retry-After`. The answer for too many unfinished uploads says
   when the first of them expires, and `listIssueAttachments?unfinished=true` lists the caller's own. Refused CSV imports
   no longer use up the workspace's budget. A connection to the event stream is read at 5 messages a second after a burst
   of 20: each message costs database lookups, and a normal client sends a few a minute.
5. **Nothing changed means nothing happens.** An issue update that sets what the issue already has returns it with the same
   version, and writes no activity, audit entry or event.
6. **Plausible dates.** New issue and milestone dates lie in the years 1900 to 2200; a stored date outside may stay. On
   create, an explicit `null` start or due date keeps a template's date out (ADR 0034).
7. **A release is recorded once.** Only an open milestone can be released (409 `milestone_released` or `milestone_closed`);
   reopening is the way to release again.
8. **Lists that hide nothing.** `listIssueComments` and `listIssueActivity` take `order=newest`. `listAgentRuns` takes
   `group` (attention, active, finished) and always returns `groupCounts`, so the Agents page's Needs attention is
   complete however many runs finished since. `read-all` takes a notification `kind`, and `kindUnreadCount` counts one.
9. **Small HTTP rules.** The bearer scheme is case-insensitive. HEAD is served as the GET it stands for, changed before
   routing so that scopes, limits and checks keyed by method see a GET. An unknown export `format` is 422.
10. **MCP.** `search_issues` pages with `cursor` and `nextCursor` and checks its filters the same way with and without text.
    Argument errors read like the other tool errors, name the argument and end in a code. Agent tools need a token of an
    agent profile's service identity: without one they are not listed, and calling one says `agent_profile_required`.
    HTTP-level errors are problem+json, with the SDK's text in `detail`.

## Consequences

- An API client that relied on the old leniency can see new refusals (docs/COMPATIBILITY.md lists them).
- An event may name a stage without moving it (`stageId` alone).
- A client newer than its server is told about a property the server does not have yet, where it was ignored before.
  Upgrade the server first, then the agent adapter and other clients.

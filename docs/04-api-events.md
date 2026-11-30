# API, events and synchronization

## Contract
REST JSON `/api/v1`; OpenAPI source is authoritative and generated clients are committed. Use explicit operation IDs and shared error models. UUID strings, RFC 3339 instants, ISO date-only values, opaque cursors. Avoid unbounded lists; default 50, max 100, stable sort. Allowlisted include/expand, no arbitrary field SQL. Responses use `application/problem+json` with machine-readable `code`, safe detail, request ID, field errors and current version where authorized. HTTP 400 malformed, 401 unauthenticated, 403 denied scoped action, 404 inaccessible/not found, 409 semantic conflict, 412 stale If-Match, 422 invalid transition/fields, 429 throttled; 503 transient unavailable. No sensitive exception traces.

Mutating issue/board/workflow operations require `If-Match` using strong version ETag (missing -> 428); create/action retry via `Idempotency-Key` scoped actor+org+route and request digest. Same key with different payload conflicts. Return committed object/version. Never silently overwrite concurrent edits; client fetches current version, displays local draft and permits explicit retry after review. Use PATCH typed DTOs that distinguish absent from null. Bulk mutation later returns explicit per-item results, each validated; atomic only if explicitly requested and bounded.

## Endpoint inventory (MVP unless marked later)
| Group | Methods and paths relative to /api/v1 |
|---|---|
| Setup/auth | GET /instance, POST /setup, POST /auth/login, /auth/logout, /auth/refresh, /auth/totp/verify, /auth/recovery; passkey registration/assertion options and finish; OIDC start/callback; GET /auth/authorize, POST /auth/token; GET /me, /me/sessions, DELETE /me/sessions/{id} |
| Orgs/teams | GET/POST /orgs; GET/PATCH /orgs/{org}; GET /orgs/{org}/members; PATCH/DELETE /orgs/{org}/members/{user}; GET/POST /orgs/{org}/invites; DELETE /orgs/{org}/invites/{invite}; POST /orgs/{org}/invites/redeem; GET/POST /orgs/{org}/teams; GET/PATCH /orgs/{org}/teams/{team}; GET /orgs/{org}/teams/{team}/members; PUT/DELETE /orgs/{org}/teams/{team}/members/{teamUser} |
| Projects | GET/POST /orgs/{org}/projects; GET/PATCH /orgs/{org}/projects/{project}; GET/POST /orgs/{org}/projects/{project}/grants; DELETE /orgs/{org}/projects/{project}/grants/{grant}; POST /orgs/{org}/projects/{project}/archive and /restore; issue type, label, field and workflow bindings |
| Issues | GET/POST /orgs/{org}/issues; GET/PATCH/DELETE /orgs/{org}/issues/{id}; GET /orgs/{org}/issues/by-key/{key}; POST /issues/{id}/transition, /move, /restore; children, relations, references, assignees, activity under org/issue path; DELETE links by ID |
| Config | CRUD /orgs/{org}/issue-types, /fields, /labels, /workflows; POST /workflows/{id}/draft, /preview, /publish; GET /versions; all workflow URLs org-scoped |
| Views | CRUD /orgs/{org}/views; GET /views/{id}/results, /columns; POST /views/{id}/move-card, /reorder; validated filter AST and view sharing, version check |
| Collaboration | GET/POST /orgs/{org}/issues/{id}/comments; PATCH/DELETE /comments/{comment}; POST /attachments/initiate, /attachments/{id}/complete; GET authorized download; DELETE attachment; all org/issue scoped |
| Search | GET /orgs/{org}/search?q=...&cursor=...; authorized users/issues/projects/labels; limited query length and result count |
| Git | CRUD /orgs/{org}/git/connections, repository sync; POST /projects/{id}/repositories; POST /issues/{id}/git-links; GET/DELETE links; POST /webhooks/github/{connection} (signature-based, no session); connection test |
| Admin | GET /admin/health, /admin/metrics summary, /admin/audit, /admin/backups; POST /admin/backups; backup schedule update, CLI-only restore; org export endpoint with authorized scope |
| Later | /orgs/{org}/notifications, /templates, /recurrences, /releases, /milestones, /automations, /agent-profiles, /pipelines, /agent-runs, /approvals, /budgets, /plugins, /publications, /webhooks; /public/{token} projection; MCP endpoint with separate scoped auth |

Abbreviated child paths above inherit their full org parent; finalize OpenAPI in Phase 0/1 and add resources incrementally. No endpoint is implemented by this spec. Every operation has operation-level role/scope requirements and integration tests. Service identities cannot reuse human session routes.

### Example transition
`POST /api/v1/orgs/{org}/issues/{id}/transition`, `If-Match: "17"`, body `{"transitionId":"uuid","fields":{},"acknowledgedWarnings":["blocked"]}`. Server loads latest issue/relations, checks permission/version/typed conditions/validators, writes status+version+history+outbox atomically; returns updated issue with ETag. Cannot use PATCH status to bypass transition. A board move uses the same service.

## Real-time protocol
WebSocket `/api/v1/events` on same origin. Browser cookie handshake validates Origin; native bearer header; no long-lived credentials in query string. Authenticate first, then subscribe to org or explicit views with an opaque scoped resume cursor. Server sends hello, heartbeat, event, resync_required and permission_revoked. Event payload: eventId, type, occurredAt, resourceType, resourceId, version, minimal allowed metadata, cursor. Internal global sequence not exposed as a tenant-wide leakage channel. Clients dedupe by eventId, ignore stale versions, invalidate queries or apply safe changes. Fetch canonical state when in doubt. Race-free snapshot + replay: obtain cursor with authorized snapshot, replay retained authorized events after it, then stream; reconnect exponential jitter and refetch if cursor too old or policy changed. Permission checks at replay/delivery; revoked access forces query purge and subscription reset. Do not use WebSockets as an authorization bypass or exclusive mutation channel.

Outbox inserted in transaction. Worker leases and dispatches at least once; consumers idempotent. LISTEN/NOTIFY only wakes subscribers. Bounded event size/queue; slow clients disconnect and resync. Presence ephemeral TTL (proposed heartbeat 20s, expiry 60s) per permitted issue/view, no typing content; never show hidden users across tenant boundaries. Presence is advisory, not a lock.

P1-4 stages committed events through River. The replay index uses staging order under the organization lock so retries cannot fall behind a cursor. Internal delivery rechecks session, organization membership, and resource permissions before handing off metadata. P3-4 owns the WebSocket, transport cursors, and permission-revoked signals. See ADR 0012.

Search: PostgreSQL full-text + trigram fallback, rank plus stable ID tie-break, explicit filters for projects/type/status/assignee/labels/date/custom field; authorization before ranking and counts. No raw SQL or regex query language; typed AST validated against readable fields, size/depth limits. Index documents synchronously initially; later outbox indexing may be eventually consistent only with recheck of visibility.

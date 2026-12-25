# ADR 0054 — Audit log viewer

- Status — Accepted; actor naming amended by ADR 0098: instance administrators who are not members are named and marked on the organization route; ADR 0180 adds `targetName` and leaves refused sign-ins without an actor
- Date — 2026-12-04
- Amended by — ADR 0193 (audit rows: one line where there is room, shortened ids)

## Context

V6-3 (docs/18 "Admin") exposes existing audit rows to organization owners/admins and to instance administrators. `audit_events` (migration 00002) has `org_id` nullable; RLS (`audit_scope`, migration 00004) shows a row only when `org_id` equals the transaction's `schoty.org_id`, or when both are null. Rows are written redacted (no secrets or tokens), so they are returned as stored.

## Decision

- **Endpoints.** `GET /orgs/{org}/audit-events`: organization owners and admins (members and guests 403 `forbidden`, non-members and unknown organizations 404). `GET /admin/audit-events`: active instance administrators (others 403 `forbidden`). Neither is in `tokenOperations`, so API tokens get 403 `token_not_allowed`. Being an instance administrator gives nothing on the organization route.
- **Instance-level events** are the rows with `org_id IS NULL` (setup, sign-in, invites, password resets, account and backup events). The instance route runs without an organization scope, so RLS alone already limits it to those rows; the query also says `org_id IS NULL`. Organization events are seen only through the organization route.
- **Filters.** `actor` (user id), `action` (prefix, `starts_with`, so `%` and `_` are literal), `targetType` (exact), `from` (inclusive) and `to` (exclusive). Text filters are 1–100 characters without NUL.
- **Paging.** Newest first by `(occurred_at, id)` descending; the opaque cursor is base64url of the last row's `occurred_at` (Unix microseconds) and id. A cursor whose time falls outside years 1–9999 is refused before it reaches PostgreSQL. Rows inserted after the first page with a later time are not shown in that walk; nothing is repeated or skipped. `limit` 1–200, default 50. A bad cursor, a limit outside 1–200 or a bad text filter is 422 `invalid_audit_query` (other list endpoints answer 400 `invalid_page` for limits 1–100; this endpoint has its own range and code).
- **Response.** `id`, `occurredAt`, `actorId`, `action`, `targetType`, `targetId`, `clientIp`, `requestId`, `details` as stored, except that the organization route omits `clientIp`: members' addresses stay with instance administrators. `actorDisplayName` is added on the organization route only while the actor is a member of that organization (as the members list shows) or an instance administrator (ADR 0098: then `actorInstanceAdmin: true` when they are not a member, and the web shows "Instance administrator" under the name), and on the instance route for any user (instance administrators manage all accounts).
- **Query plans.** The page query has optional filters and the keyset condition as parameters; its transaction sets `plan_cache_mode = force_custom_plan` (`SET LOCAL`) so a cached generic plan cannot turn the cursor into a filter step instead of an index condition.
- **Limits.** Both operations join the per-caller costly-read limit (60 a minute per caller and operation, V5-6).
- **Schema.** Migration `00041_audit_viewer.sql` adds `audit_events (org_id, occurred_at DESC, id DESC)`. RLS is unchanged.

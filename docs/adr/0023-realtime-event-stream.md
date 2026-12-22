# ADR 0023 — Real-time event stream and presence

- Status — Accepted; amended by ADR 0098: deleting an organization wakes its subscribers, so their streams end at once
- Date — 2026-12-01

## Transport

`GET /api/v1/events` upgrades to a WebSocket using `github.com/coder/websocket` v1.8.15 (pinned). The authentication middleware has already verified the cookie or bearer credential. A cookie handshake must carry the exact instance `Origin`, which blocks cross-site WebSocket hijacking. The library's own origin check is turned off because this exact comparison replaces it, including behind proxies. Native clients use the bearer header, and no credential is accepted in the query string. The handler clears the HTTP server's read and write deadlines for the upgraded connection. Client messages are limited to 4 KiB, and each write times out after 5 seconds. A client that falls 32 messages behind is disconnected and resynchronizes when it reconnects. The endpoint is outside OpenAPI because the generator cannot describe WebSocket messages. This ADR defines the message contract.

Server messages are `hello` (`heartbeatMs`, `presenceTtlMs`), `subscribed` (`cursor`, and `reason` set to `subscribed` or `resumed`), `event` (`eventId`, `eventType`, `occurredAt`, `resourceType`, `resourceId`, `version`, `cursor`), `heartbeat`, `resync_required` (`reason` set to `cursor_invalid` or `access_changed`, plus `cursor`), `permission_revoked` (followed by close code 4403), `presence` (`issueId`, `viewers`), and `error` (`code`). Client messages are `subscribe` (`org`, optional `cursor`) and `presence` (`issueId` or null). Events carry only the allowlisted metadata from `outbox.Delivery`. They never carry titles or bodies.

## Cursors, snapshot, and replay

A new subscription starts from `Delivery.Head`, which reads the latest staged position under the shared organization lock. The client then refetches its queries, so the snapshot is taken after the head and nothing is missed. Duplicates are harmless because the client deduplicates by event ID and ignores versions it has already seen. Each event's cursor is that event's staging position, sealed with AES-GCM under a random key generated per process. The authenticated data binds it to the user, session, and organization. Global positions are never exposed. A cursor from another scope, a tampered cursor, or one from before a restart produces `resync_required` with `cursor_invalid`, and the stream continues from the head.

## Delivery and revocation

Staging calls `Hub.Notify` after its transaction commits, which wakes local subscribers immediately. A soft-deleted organization cannot be scoped, so its events stay unstaged until it is restored; the dispatch still calls `Hub.Notify`, so its subscribers' next access check fails and their streams end with `permission_revoked` at once (ADR 0098). A heartbeat every 20 seconds also runs a delivery pass, so session expiry or logout is noticed without any new event. A change that ends a person's sessions (sign-out, revoking one or all others, a password change or reset, an administrator signing them out, resetting their second factor or disabling the account) also wakes that person's streams once it commits (`Hub.NotifyUser`), so an open tab is told at once (2026-12-22). Each pass first compares an access fingerprint: the organization role plus the readable project set. If it changed, the server sends `resync_required` with `access_changed`, and the client resets every cached query for that organization. Then `Delivery.Deliver` re-verifies the membership and session under its locks and rechecks each event's resource policy at send time. A denial sends `permission_revoked` and closes the stream with 4403. The client then clears the organization's cache and stops reconnecting. Capability changes within a readable project, such as contributor to viewer, take effect at the next fetch, and the API enforces them regardless.

Notification is in-process. That is enough for the single-binary deployment. A multi-process deployment would rely on the 20-second heartbeat until a PostgreSQL `LISTEN` wake-up is added.

## Presence

Presence is advisory, kept only in memory, and never a lock. A client announces the issue it is viewing. The server checks that the user can read the issue before recording the viewer, and the client repeats the announcement at one third of the TTL. The TTL is 60 seconds. Viewers are visible only to other clients viewing the same issue, all of whom passed that read check. An announcement for an inaccessible issue returns a generic `presence_denied` and removes any earlier presence. The error repeats the `issueId` it was asked about, and the client drops its viewer list for it. Closing, revocation, or an access change removes a client's presence. Nothing about typing or content is shared.

## Web client

One stream per signed-in user and organization reconnects with full-jitter exponential backoff capped at 30 seconds, and resumes from its last cursor. Issue events refetch issue, board, search, and trash queries. View events refetch view and board queries. Comment, attachment, dashboard, label and project-part events refetch what they can have changed; other events refetch the organization's data (ADR 0171). Two and a half heartbeats without a message count as a lost connection. The issue panel bases its draft on the version it loaded. A newer remote version replaces a draft with no edits. If the user has edits, they are kept, a notice is shown, and saving goes through the existing 412 review.

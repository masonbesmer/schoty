# ADR 0028 — Native event stream, presence, and conflict states

- Status — Accepted
- Date — 2026-12-01

## Context

ADR 0023 defines the `/api/v1/events` protocol and the web client. P4-4 brings the same protocol to iOS. The native client must send its credential in the header, end with the account session (ADR 0025), and keep unsaved drafts when remote changes arrive.

## Decision

**Connection.** `EventStream` (`apps/ios/Sources/Realtime/`) runs one WebSocket per workspace (account session plus organization). `WorkspaceView` starts it in a `.task`, so a switch of session or organization cancels it. `APISession.eventRequest()` builds the `ws`/`wss` URL from the account's server and sets `Authorization: Bearer`. No credential goes in the query string. Each connection uses its own ephemeral `URLSession` with no cookies, no cache, and no redirects (`NoRedirects`), so the bearer cannot follow a redirect to another host. The connection registers an `APISession.onClose` handler, so closing the session cancels the socket immediately, and the loop stops on `CancellationError`. A 401 handshake discards the access token, and the next attempt refreshes it. A refresh that fails (`signInRequired`) ends the stream and hands control to the account screen's existing ended-session prompt. Incoming messages are capped at 64 KiB.

**Protocol.** The client implements ADR 0023 the same way the web client does. It answers `hello` with `subscribe` (plus the last cursor), refetches on a fresh subscription but not a resumed one, deduplicates by event ID (bounded memory), ignores versions it has already seen, and reconnects with full-jitter exponential backoff capped at 30 seconds, resetting after `subscribed`. `resync_required` with `access_changed` drops presence, reloads the project list and types, and reloads every screen. `permission_revoked` or close code 4403 stops reconnecting, clears the organization's content, and shows "Access removed". The client then probes the API once. If the session itself ended, the account screen takes over.

**Refetch, not patch.** Events carry no content. Any event bumps `WorkspaceStore.revision` (coalesced over 150 ms), and every visible screen reloads canonical state through the API, which applies authorization again.

**Drafts and conflicts.** The issue detail keeps an edited draft whenever a reload arrives. If the server version is newer, it shows "Someone else updated this issue…", and saving goes through the existing `If-Match` 412 flow: "Save my edits over theirs" or "Discard my edits". A reload at the same version leaves the screen untouched, so an unrelated event never resets typing. A 404 or 403 on reload clears the issue from the screen (access lost or trashed). While the stream is offline, the detail says so and that unsaved edits stay on the device. Load errors on the list, board, and detail offer "Try again".

**Presence.** The issue detail announces the open issue, repeats at a third of the server TTL while live, announces again after `access_changed`, and sends `null` when it closes. It shows "Also viewing" for other users only, filtered by the account's user ID.

## Consequences

- No offline write queue or durable cache, as docs/07 requires. A reconnect refetches what is on screen.
- Every event reloads every visible screen. That is simple and correct, but a busy organization reloads more than it needs to. Targeted reloads can come later.
- The stream's sidebar indicator shows Connecting, Live, Offline, Access changed, or Signed out.

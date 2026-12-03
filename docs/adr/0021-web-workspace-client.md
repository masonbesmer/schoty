# ADR 0021 — Web workspace client

- Status — Accepted
- Date — 2026-12-01

## Data and routing

The web client uses TanStack Query 5.107.2 for server data, as docs/06 requires. Query keys start with `schoty`, the user ID, and the organization ID. A mutation refetches that organization's queries rather than editing cached cards, so the board always shows server results. Sign-out clears the cache. P3-4 will replace broad invalidation with event-driven updates.

Workspace locations live in the query string of `/`: `org`, `project`, `view`, `issue` (key or ID), `q`, and `trash`. Sign-in redirects already preserve `/` with its query through `SafeNext`, so deep links to issues by key or canonical ID survive login without widening the redirect allowlist. Navigation uses `history.pushState`. No router dependency was added.

## Contract change

`ProjectIssueType` gains `statuses`, the bound workflow's statuses in definition order. Project readers receive them in `GET /projects/{project}/issue-types`. Before this change, only workflow administrators could read status names, but every board and list reader needs them. Status IDs and names were already visible on issues and through the transitions endpoint, so this adds no new disclosure.

## Board interaction

Cards are native HTML drag sources. A drop reads the issue ID from the drag data and places the card before the card under the pointer, or at the end of the column. The keyboard alternatives are Alt+Arrow on a focused card and a Move dialog that chooses the column and position. A live region announces each completed move. `transition_choice_required` opens a dialog listing the server's candidates. `transition_warning` asks for explicit acknowledgment. `stale_board`, `stale_version`, and `invalid_page` refetch the board and explain the change.

The issue panel keeps unsaved edits on `412`. The user can review the conflict, then save over the newer version with its returned version or discard the edits. The description uses the shared Tiptap schema in a separately loaded chunk, so list and board screens do not download the editor.

## Browser test order

All browser specs share one disposable instance. Playwright projects run them in a fixed order: `auth` performs setup, `issues` signs in with the owner's password, and `totp` runs last because it enables two-step verification for the owner.

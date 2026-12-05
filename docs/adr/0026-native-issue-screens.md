# ADR 0026 — Native issue screens

- Status — Accepted
- Date — 2026-12-01
- Amends — ADR 0002 (date decoding)

## Structure

`SchotyRoot` shows the workspace when the account screen has an open `APISession` and organization; otherwise it shows account and server selection. The workspace is keyed by session identity and organization, so a switch discards every screen's state. `WorkspaceStore` holds the organization's `IssueAPI`, its readable projects, and an in-memory cache of project issue types. After every mutation it bumps a revision, and the lists, boards, and detail reload. Nothing is written to disk (docs/07).

The workspace is a three-column `NavigationSplitView` (sidebar: projects, boards, search; content: list, board, or search; detail: issue). On a compact width only `List` selection pushes a column by itself, so the workspace sets `preferredCompactColumn` to the detail when a search result, board card, or child link selects an issue. Duo posture layouts remain P4-5.

## Screens

- **List**: sort (created, updated, priority, due, title), keyset paging, quick add, and full create.
- **Create**: title, active type, priority, due date, the type's custom fields, and a plain-text description sent as paragraphs. The same sheet creates a child with `parentId`.
- **Detail**: workflow transitions with the open-blocker acknowledgement, and a versioned edit of title, priority, dates, and custom fields. A 412 keeps the draft and offers "Save my edits over theirs" or "Discard". A newer version from a reload replaces a clean draft but never an edited one. The edited draft keeps its base version, so saving reports the conflict. The screen also has parent and child links, adding a child, and trash with an explicit "detach children" confirmation on `issue_hierarchy_conflict`. Rich description editing, comments, and attachments belong to P4-3. Person fields are read-only, as on the web.
- **Board**: status columns plus the unmapped group, drag and drop (`draggable`/`dropDestination`) with neighbour anchors, and the transition-choice and open-blocker prompts. A stale board gets a refresh message. A visible **Move…** button beside each card opens a column and position sheet, so moving needs neither dragging nor a long press. Each card also has "Move to <column>", "Move up/down", and "Move…" accessibility actions (used by UI tests and Voice Control), and each move posts an accessibility announcement. The board is one scroll view in both directions. Per-column vertical scroll views nested in a horizontal one left stale accessibility frames, so the move button reported positions about 80 pt off. The move control sits beside the card's open button, not on top of it: an overlay made one tap open the issue.
- **Search**: debounced organization search grouped by kind. Issue results open the detail.

## Dates

Go writes RFC 3339 with fractional seconds only when they are non-zero. The runtime's default transcoder rejected them, so the first issue created by the app failed to decode. `Client.schoty` now installs `SchotyDateTranscoder`, which accepts both forms. A contract test covers it.

## UI-test sign-in (Debug only)

XCUITest cannot reliably drive the ephemeral system browser sheet. In Debug builds only, `SCHOTY_UITEST_SERVER`, `SCHOTY_UITEST_CODE`, and `SCHOTY_UITEST_VERIFIER` launch variables complete the normal sign-in: the instance check, PKCE exchange, and Keychain save. The test runner gets the one-time code from the real consent API. `SCHOTY_UITEST_KEYCHAIN` selects a separate Keychain service and empties it at launch. Release builds do not compile this code. No token or password is passed to the app.

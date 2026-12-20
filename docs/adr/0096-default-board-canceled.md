# ADR 0096 — The default board shows a Canceled column

- Status — Accepted 2026-12-18 (operator review)
- Date — 2026-12-14
- Amends — ADR 0083 (the default board's columns and filter)

## Context

ADR 0083 gives every project a default board with columns for the `todo`, `active` and `done` statuses of its main workflow, and a filter that leaves out `backlog` and `canceled` issues. Backlog stays off on purpose: "Move to board" takes issues out of the backlog, so an issue is in one place or the other. Canceled was left off with it. Huly's board shows a Canceled column, and on 2026-12-14 the operator asked for it ("Where is the cancelled column on the Kanban view?", then "Yes, let's make that change").

## Decision

1. A new project's default board also has one column per `canceled` status of the main type's workflow, after the others in workflow order, and its filter adds `status-category` canceled. Every active type's canceled statuses map to the column of the same status, else the first canceled column, as for the other categories. Binding a type to another workflow maps its canceled statuses again.
2. Migration `00066_default_board_canceled` replaces `schoty_create_default_board` and `schoty_map_default_board`, and upgrades existing default boards whose filter is still exactly the one Schoty created and that map no canceled status yet: their filter gains the canceled category and they get the Canceled column(s) after their last column (within the 50-column limit), mapped for every type. Boards whose filter someone edited are left alone; their owners can add the column with Edit columns and View settings.
3. Backlog stays off the board.
4. Down restores the three-category functions for boards created afterwards; boards already upgraded keep their Canceled column and filter.

## Consequences

- No API, OpenAPI or web change: the board shows whatever columns the view has, with Huly's Canceled colours (ADR 0091).
- Issues canceled before the migration now show on upgraded boards, in the Canceled column.
- iOS is frozen; its board shows the extra column from the same API. Nothing to record beyond that.

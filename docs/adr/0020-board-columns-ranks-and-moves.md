# ADR 0020 — Board columns, ranks, and card moves

- Status — Accepted
- Date — 2026-12-01

## Columns and mappings

Migration 00014 adds `board_columns` and `column_status_mappings` to saved views. A column has a name and a server-assigned position. A mapping assigns one `(project, type, status)` to one column of a view. A view maps a given status at most once. Each column has at most one default mapping per project and type. The board groups issues by status. Other groupings from docs/05 remain later work and the API rejects nothing silently: it exposes only status columns.

`PUT /views/{view}/columns` replaces the column set under the view ETag and requires edit rights on the view. Each mapping must name a project the caller can read, a type bound to that project, and a status of the bound workflow. Mappings for projects the caller cannot read are neither returned nor changed. An editor cannot remove a column that still holds such mappings, so a hidden board configuration never disappears through a partial view. A board has at most 50 columns and 1,000 mappings.

Issues whose status has no mapping in the view appear in the unmapped group (`GET /views/{view}/cards` without `column`). The columns response reports the unmapped count, so no issue that matches the view becomes invisible.

## Ranks

`board_ranks` gains a nullable `column_id` and the rank uniqueness changes from `(view_id, rank)` to `(view_id, column_id, rank)` with `NULLS NOT DISTINCT`, so the Phase 0 proof rows keep their constraint. Cards are ordered by the rank in their current column, then by issue ID. A card without a rank in its current column follows the ranked cards. A rank row left in an old column after a status change is ignored.

A move locks the view row, then computes a key with `internal/rank` against the real neighbors in the column, including cards the caller cannot see. This prevents collisions with hidden ranks. Neighbor IDs must be visible cards in the target column, and a previous neighbor must sort before the next neighbor. Otherwise the server returns `stale_board`. When an anchor has no rank yet, the server ranks the caller's visible unranked cards in that column up to the anchor in ID order, at most 1,000 cards. A view with a configured sort disables manual ranking: moves can still change status, but neighbor positioning is rejected.

Each rank change increments `saved_views.board_version`. Card pages include it in their cursor identity, so paging across a reorder fails with `invalid_page` and the client refetches.

## Moves

`POST /views/{view}/move-card` and `POST /views/{view}/reorder` use the issue ETag and an idempotency key. The issue must match the view filter for the caller. A move into the column that already maps its status only ranks the card. Otherwise the server collects the available transitions from the current status to statuses that the target column maps for the issue's project and type. It rejects the move if none exist. It uses a requested transition only if it is a candidate. Otherwise it uses the column default when exactly one candidate reaches it, or the only candidate. If several remain, it returns `409 transition_choice_required` with the candidates and no change. The transition runs through the same engine as `POST /issues/{issue}/transition`, including validators, fields, and warning acknowledgment. Status, rank, receipt, audit, and outbox events commit in one transaction.

Only view readers who can mutate the issue can move cards. Editing view configuration remains a separate permission.

## Workflow publication

Publication preview reports board mappings that reference removed statuses. Publishing requires each such status to have an issue status mapping or to appear in `disableBoardMappings`. A status mapping re-points the board mapping to the new status unless the view already maps that status for the project and type. In that case, and for disabled mappings, the mapping is deleted. Re-pointed mappings keep their default only when the column has no other default for the project and type. The preview token covers these mappings, and the changes commit with the issue migration.

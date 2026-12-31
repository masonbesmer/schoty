# ADR 0209 — Work-in-progress limits on board columns

- Status — Accepted (the operator said "Do server changes if needed" on 2026-12-29 to close the limits ADR 0208 left to the server; how it
  works was chosen while building and is not reviewed by him yet)
- Date — 2026-12-29
- Amends — ADR 0020 (board columns, ranks and moves), ADR 0176 and ADR 0208 §3.7 (board moves and their message)
- Closes — ADR 0208, "Not done because the server lacks it": WIP limits per board column

## Context

The Laws of UX ask that a countable goal shows how far it has come (goal-gradient effect) and that unfinished work stays visible (Zeigarnik
effect). A board column is where work in progress piles up, and mainstream boards let a team say how much a column should hold. Schoty stored no
such number, so the board could only show a bare count.

## Decision

1. **A setting of the column.** `board_columns.wip_limit` (migration 00204): a whole number from 1 to 999, or none. It is saved with the rest of
   the columns (`PUT …/views/{view}/columns`, `wipLimit` on each `BoardColumnInput`; omitted or null means none), so it follows that operation's
   rules: only those who may edit the view's columns, the view's version (`If-Match`), the `view.updated` audit entry and event. A value outside
   1–999 is 422 `invalid_board`; a value that is not a whole number is 400. A save that leaves it out clears it, as with every column setting.
2. **Everyone who reads the board reads it.** `BoardColumn.wipLimit` in `getBoardColumns` and in the answer of the save; absent when none. A board's
   columns are read only by those who can read the view, so another workspace sees nothing (404).
3. **Advisory, never a block (Flow).** A move or a backlog move into a column at or over its limit is made like any other. Its answer
   (`BoardMoveResult`) adds the target column's `wipLimit` and `columnCount`, how many of the column's cards the caller now sees, counted as the
   board's head counts them (the view's filter and closed-card rules); both are absent for a column without a limit. A repeated request answers the
   same way. The count is per reader, as the column head's count is: a limit counts the cards the reader can see.
4. **The web says it plainly.** Edit columns has a "Limit" field per column (`CountInput`: "1,000" or " 5 " are read, empty is none). The column head
   counts "n of m" and a bar under it (`LimitMeter`, a `progressbar` whose text says "at the limit" or "over the limit by k") is full at the limit;
   past it the words "Over limit by k" and a warning icon stand beside the bar, so the state never rests on colour. The phone's column strip shows
   "n of m" and "Over by k". A move's toast adds "… is now at its limit of m." or "… is over its limit of m.", with Undo as before.
5. **Copies keep it.** "Save as view…" copies a board's limits with its columns. A workspace archive carries the column (the export and import
   copy `board_columns` whole). Duplicating a view still copies no columns.

## Alternatives

- **Refuse moves into a full column.** That blocks work at the moment someone is moving it; a team that wants a hard stop can see the over-limit
  state and talk about it. A refusal would also need an override for every client (web, iOS, MCP, automations).
- **Count all cards, whoever can see them.** A reader would see "5 of 5" over a column showing three cards, and the count would tell people what
  is in projects they cannot read.

## Consequences

- Boards from before keep no limits until someone sets them; nothing else changes for them.
- The move answer costs one count query when the target column has a limit.
- iOS shows no limit until it catches up (docs/IOS-DEBT.md).

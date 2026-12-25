# ADR 0198 — Saved lists as the Issues table, values changed in the row, keys through lists and boards

- Status — Accepted (the owner answered yes to the first four on 2026-12-25; how they work was chosen while building and is not
  reviewed by him yet)
- Date — 2026-12-25
- Amends — ADR 0183 (which lists are a table, what its cells do), ADR 0189 (saved lists), ADR 0084 (row menu), ADR 0133 §2 and
  ADR 0091 §7 (keys on a board, where Move… stands on a touch screen), ADR 0169 (dialogs of the issue menu), ADR 0197 §1
- Evidence — QA and design pass on `develop` d311c32, 2026-12-24: findings R02b-15, R02b-21, R02b-23, R03c-8, R04-12, R04b-4

## Context

Saving the Issues page as a view opened another kind of page. Setting a priority from a list was a menu, a dialog in the middle of
the screen, a native select and Save. Every row was three Tab stops and every card four to six, with no other way through. On a
phone a card moved only by a dialog, the tenth item of its menu.

## Decision

1. **Saved list views, My issues and All issues are the Issues page's table**: the same columns, header row, page column and
   checkbox gutter (empty, since nothing is selected there). A list that may hold several projects has a Project column, which
   goes at 64rem, where the key's prefix still names the project; the other columns go 10rem sooner beside it. A saved list grouped by status
   starts with Backlog folded, as the page does, but only when its first page has issues to do or in progress, so that
   a list never opens with every row folded. The view's columns, custom fields,
   grouping and sort hold as before. My work and an epic's children keep the rows of ADR 0165.
   **The "Table" display of ADR 0084 is gone** (the owner, 2026-12-25: remove "Table", "List" stays). It was a choice in the address
   (`display=table`), never stored with a view, so no view changes: every list view opens as the list, with its columns, sort,
   grouping and filter, and an address that still says `display=table` opens it too. It was the only thing under a saved list's
   View options, so that button is gone there; List, Calendar and Timeline beside the name say what is shown.
2. **Status, priority, start and due date are changed in their cells.** The value is a button that takes exactly the room of its text,
   with a hit area of 24px (44px on touch) behind it, filled only while pointed at or open. It opens the popup of the issue's properties and
   choosing saves. An empty cell shows how to set it while the row has the pointer or the focus, never at rest and
   not on touch, where a tap there means the row. Readers without the right to change the issue get text.
   Grouped by status there is no Status column (ADR 0165), so there the status is changed from the row's menu.
3. **Not on a folded list** (52rem and narrower, so every phone): the line under the title has no room for targets of 24px, let
   alone 44, and the row's own tap would be missed. The row's menu opens the same popups.
4. **One control for one value.** Change status…, Priority…, Milestone…, Start date… and Due date… in the menu of a row, a card or an issue
   open the popup too, at the "…" or at the pointer. Assignees… and Labels… keep their dialogs: several values, one Save.
5. **What a change says.** The new value shows at once. A message confirms it, and adds where the row went when that is
   another group, a folded one, or out of the list. Focus stays at the place, on the row that is there now, as after
   Move to board: the next thing to do in a list is the next row. When someone changed the same property since the popup opened, theirs
   stays and the message says what it is; choosing again replaces it. Another field changed meanwhile is no conflict; a status
   change is then sent once more, if the status is still the one it was chosen from. A row that leaves while its popup is open hands the focus on in the same way.
6. **Arrow keys and J, K, H, L.** Up and Down go from row to row and from card to card; a folded group and a "more" button are
   stops, and Enter works them. Left and Right go to the lane beside, to the card at the same height, past empty lanes; in a table row they go through
   the title and the values that can be changed, and Up and Down then keep to that value (or the checkbox). J and K also enter the list or
   board from elsewhere on the page; arrows there scroll, as they do past the last row. Nothing listens while someone types, with a dialog, menu or popup open, or with
   Alt, Ctrl or Shift. They work on the Epics page too, not in the sub-issues of an issue.
7. **Tab order stays, no roles are added.** The value buttons are no Tab stops: a row would have seven. They are reached with
   Left and Right, and the row's menu, a Tab stop, has the same. A screen reader's own reading keys never
   reach the page, and nothing asks it to leave that mode.
8. **Move to Done** stands with Move… right under Open in a card's menu on a coarse pointer or at 650px and narrower. It is an ordinary
   board move with its rules, questions and announcement (the board has no undo). The reader stays in the lane, on the card that comes up. Of several done
   statuses it takes the first in the workflow's order that has a column on this board, and names it ("Move to Shipped").
   It is missing on a done card and on a board without such a column.
9. **"Required on" says None** in the table of fields (ADR 0197) when no type requires the field.

## Alternatives not taken

- Roving `tabindex` over rows and cards: Tab would skip what it reaches today, for everyone who has learnt it (ADR 0133 §2).
- `role="grid"`: it promises keys and cell navigation in every column and takes the reading keys away.
- Focus follows a row to its new group, as a card on a board: it scrolls the reader away from the rows they are working through.
- Assignees in the cell: not asked for; the menu has it.

## Consequences

- The visual baselines of saved lists, My issues and All issues change.
- Rows of a saved list are as tall as on the Issues page: taller than before where an issue has a description.
- The Change status dialog and its component are gone.
- iOS keeps its own lists; see docs/IOS-DEBT.md.

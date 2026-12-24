# ADR 0176 — Board moves, bulk edit and small-screen rules after the pre-release QA

- Status — Accepted
- Date — 2026-12-22
- Amended by — ADR 0187 (§7: every failure message stays); ADR 0189 (§7: the page scrolls by the bulk bar's height); ADR
  0190 (§2: a card moves with the answer); ADR 0192 (§9: agenda on short touch screens)
- Amends — ADR 0074 (card fields), ADR 0036 and 0084 (bulk edit), ADR 0162 (§3 rows, §4 bulk dock, §5 calendar, §7 schedule
  toolbar), ADR 0165 (§4), ADR 0166 (the epic page, milestone actions)
- Evidence — QA of `develop` f275947, 2026-12-22: findings P06, P07, P09, P10 and P15

## Context

The board and the issue lists are the most used pages. The QA found moves that changed data without saying so, results drawn
where nobody was looking, focus lost after keyboard moves, and widths between a phone and a desktop where titles shrank to a
few pixels.

## Decision

1. **A card moves only where it has a place.** Within its column a card changes its place among the others, so a reorder is
   sent only with a neighbour. On a sorted or filtered board there is no such place: the card's own column takes no drop, and
   Alt+Up and Alt+Down say why nothing happens. The Move… dialog opens on the present place; confirming it unchanged does
   nothing. A drop's place is the gap nearest the pointer, and a line shows it.
2. **A moved card is drawn from the move's answer**, in the filtered and sorted query too, and keeps focus in its new column
   until the refetched board is drawn.
3. **Card fields** gain `milestone` and `children`. Absent still means all. Every card showed both before this, so
   migration 00155 adds them to the views that stored their own list, and their cards stay as they were.
4. **Display switches are optimistic**: they change at once, are sent one after another with the version the last answer gave,
   and go back if one is refused.
5. **No board swimlanes in this release.** Boards draw status columns; the stored `grouping` of a board is kept and unused.
6. **Rows.** The two-line row of ADR 0165 stands at every width, and ADR 0162 §3's one-line row and its 54, 58, 64 and 24rem
   steps are gone. A list that shows start or updated dates moves its dates and avatars under the title from 70rem down, each
   date with its name; others from 40rem.
7. **Bulk edit.**
   - The selection is the selected issues that are in the list. "Select all shown issues" leaves collapsed groups out.
     While changes are staged, another filter, mode, sort or grouping asks first, since it can take those issues off the page.
   - The bar docks to the bottom at `(max-width: 900px), (max-height: 700px)`: there the bar at the top covered a third of
     the window or more. The row is 56px under every pointer.
   - A result without failures is a toast, and focus goes to a changed row. Failures stay in the bar with their issues.
8. **Header on small screens.** At 650px or narrower: the name and the actions, then one row, scrolling sideways, of the
   switcher, the tools, the filters, the modes and the count. At 600px or shorter, and at least 54rem wide, both rows share
   one line and the name gives way first.
9. **Schedule.** The calendar is an agenda at 46rem or narrower (an unfolded phone in portrait). The Show and Zoom labels are
   for assistive tech only at 32rem or narrower, so the toolbar is one row. A click on another month's greyed day shows that
   day and keeps the month. In a day, short issues come before long ones. Milestones have their own line on the timeline's
   axis, and today is marked.
10. **The epic page** uses the Epics page's column, groups and progress, with the due date and New child issue. A milestone's
    actions keep one order and one line, Release… and Reopen in the same place.

11. **Card buttons under touch** keep their 24px look. An invisible 44px box around each takes the tap; where two rows of
    buttons stand on one card, their boxes meet between the rows.

## Consequences

- Contract (additive): two more values of `ViewDisplay.cardFields`. A client that validates the list must know them.
- Tablets and unfolded phones get the docked bulk bar; the bar at the top is for larger windows.
- The API still accepts a reorder without neighbours, which puts the card last; the web no longer sends one.

# ADR 0162 — Small and mid-width screens get their own layouts

- Status — Accepted
- Date — 2026-12-20
- Amended by — ADR 0165 (§3, rows are always two lines), ADR 0176 (§3, §4, §5, §7); ADR 0192 (§5: agenda on short touch
  screens; §7: tinted bars, months on the axis); ADR 0194 (§6: Approve and Reject 1rem apart)
- Amends — ADR 0084 (shell), ADR 0086 (navigator), ADR 0091 (board), ADR 0133 (one design language)
- Evidence — operator report from an unfolded foldable iPhone ("site is very short… can't see very much"), 2026-12-20;
  a QA sweep of every page at 1000×540, 703×880 and 393×660 under touch emulation, and an Impeccable critique of the
  results (small-screen layouts were "the desktop layout squeezed"; design health 28/40)

## Context

Below desktop widths the web app shrank its desktop layout instead of laying itself out for the screen. On an unfolded
foldable (about 1000×540 landscape, 703×880 portrait) the open navigator took a third to a half of the width, so issue
titles collapsed to one letter and the issue view lost its properties column. On a phone (393px) the board stacked its
columns, so "In progress" sat below every "To do" card. The bulk-edit form was a 600px block at the top of the list.
The calendar showed "ATL…" chips. The timeline cut off at the 11th of the month, and the Approvals page read as a
debug list. Each fix below is scoped to the widths where the old layout failed; desktop is unchanged except where
noted.

## Decision

1. **Navigator as a drawer from 651px to 1100px.** In that range only the 68px rail takes layout space. The rail's
   toggle opens the panel over the content (`--shadow-3`, no backdrop, a `--fast` slide removed under reduced motion).
   It closes on a destination, on a route change, on Escape (focus returns to the toggle) and on a tap outside.
   The panel starts closed there and never writes the stored desktop preference. 1100px is where the pushing layout
   still leaves the issue view the 721px it needs for its properties column. Above it, nothing changed; below 651px
   the phone menu is unchanged. `DRAWER_QUERY` in `drawer.ts` is the single source, and a unit test keeps the CSS
   rules in step with it.
2. **Board on a phone: one column at a time.** At 650px and narrower the board scrolls sideways with mandatory scroll
   snap (one column per swipe, a 32px peek of the next one).
   - A sticky "Columns" strip lists every column with its icon, name and count. The column in view is marked
     `aria-current` and kept in sync as you swipe; tapping a name brings its column into view.
   - Cards scroll with the page, not inside the column, so Safari's bars collapse and the scroll-to-top gesture works.
     The board takes the height of the column in view.
   - The strip is rendered only at that width, so wider layouts don't carry a hidden second copy of the names.
3. **Issue rows put the title first.** The list's own width decides the layout (container queries on `.issue-list`), so
   rows follow the navigator's state.
   - **Wider than 54rem:** one line. The type's name shrinks to its icon at 64rem, and the status's name at 58rem
     (clipped, not removed, so screen readers still read them). Label chips that do not fit drop whole before the
     title loses width.
   - **At 54rem or narrower:** two lines. Priority, key, status icon and title on the first line; type, blocker,
     parent, progress, labels and fields on the second, indented under the title, with dates and avatars at its end.
     Lists that show start, updated or custom-field columns switch at 70rem.
   - **Phones:** on a 30rem list the title may take two lines; at 24rem it gets a line of its own.
   - The layout is CSS only: DOM order, classes, roles and names are unchanged. This replaces the 40–50rem band added
     for QA finding Q6.
4. **Bulk edit docks to the bottom on narrow or short screens** (`(max-width: 650px), (max-height: 600px)`).
   - One 56px row (plus the safe-area inset): "N selected", Status and Assignee quick picks, "More…" and Clear
     selection.
   - "More…" opens every existing control in a bottom sheet (a modal dialog, 80svh, Escape returns focus to "More…").
     Each control is built once and placed by layout, so the quick picks and the sheet share one handler.
   - The list and `scroll-padding` make room for the bar, and toasts move above it. Larger screens keep the sticky bar
     unchanged.
   - `viewport-fit=cover` is set, with body side padding for a landscape notch.
5. **Calendar on a narrow screen is an agenda.** When the calendar is 40rem or narrower, its month and week displays
   become an ordered list (named "<view> · Agenda") of the days in the period that have something on them, plus today:
   - Each day is a heading; today is marked `aria-current="date"` with an icon and the word "Today".
   - Each issue row links to the issue: status icon, key, a one-line title and a marker (Starts, Due, Starts and due,
     Continues), with a "Change dates for KEY" button that opens the existing Dates dialog.
   - An issue appears on its first day in the period, its due day and today, not on every day it spans. Milestones
     appear on their day. An empty period says so.
   - A width hook (ResizeObserver, measured before the first paint) picks the markup, so the page never carries both
     copies and the grid's `data-day` locators stay unique.

   Wider than 40rem the grid, its keyboard, drag and day panel are unchanged. Today scrolls today into view.
6. **Approvals are cards.** Each pending approval is one card on the raised surface:
   - the headline is what will happen, with the issue key as a link;
   - a muted meta line: who asked, the kind, and the expiry as relative time, with the absolute time in the display
     time zone. In the last hour the expiry gets a warning icon and bold text, not colour alone;
   - "Technical details" (payload, full hash) folded away;
   - Approve and Reject at the foot, full width side by side under 40rem.

   The run page's "Waiting for a decision" box uses the same item without the card edge. Names, labels and behaviour
   are unchanged.
7. **One schedule toolbar; a timeline that fits.**
   - Calendar and timeline share one toolbar row: Previous and Next icons, Today, a short period label ("December
     2026") and Zoom or Show.
   - The view's second heading is visually hidden; it still names the calendar table.
   - Help text follows the pointer: keyboard and drag sentences for a fine pointer, a tap hint for touch.
   - The timeline's day width is the free width divided by the days, clamped per zoom. Bars and milestone marks are
     cut to the period, so the whole month fits instead of stopping at the 11th. If the timeline must scroll, it
     scrolls inside itself, never the page.
   - The per-row "Dates" button shows on row hover or focus. Under touch, a tap on a bar opens the same Dates dialog.

## Consequences

- Between 651px and 1100px the navigator no longer remembers being open; it is a drawer there.
- On a phone a swipe that lands on another column scrolls the page back to the top of that column.
- On touch a tap on a timeline bar now opens its Dates dialog; the row's label still opens the issue.
- On desktop the timeline's "Dates" button is hidden until the row is hovered or focused.
- Three e2e checks changed with the layouts they assert:
  - `qa4-w1.spec.ts` (the phone board is side by side, not stacked);
  - `qa2-f6.spec.ts` (the phone bulk bar is fixed and has a sheet);
  - `v05.spec.ts` (a timeline day's width is read from the axis).
- The iOS app is unaffected (change freeze).

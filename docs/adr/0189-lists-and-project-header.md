# ADR 0189 — Lists read alike, and a project's header stays in place

- Status — Accepted (chosen during the QA and design pass; not reviewed by the operator yet)
- Date — 2026-12-24
- Amended by — ADR 0198 (saved list views, My issues and All issues are tables)
- Amends — ADR 0084 (backlog drops, Save as view), ADR 0091 §3 (header order), ADR 0163 §1 (New project), ADR 0165 (text
  and avatar sizes), ADR 0166 (columns of My work, Epics and Milestones), ADR 0170 §3 (links of issue rows), ADR 0176 §7
  (the bulk bar), ADR 0183 §2 (Updated), ADR 0186 (which lists have its sizes, what replaces dropped columns)
- Evidence — QA and design pass on `develop` d311c32, 2026-12-24: findings R02, R02b, R05-11, R10-1, R10-3, R10-6,
  R13-29

## Context

The operator chose larger, darker text for the project's Issues page (ADR 0186); the other lists kept 12px grey lines.
The project's name stood 72px further right on Board and 45px on Epics than on the narrowest tab, because the tools
stood before it and the pages had different columns.

## Decision

1. **Every issue list has ADR 0186's text**: the title 16px, everything else 14px, nothing in `--faint`. Each list keeps
   its own layout: only the project's Issues page is a table; saved lists and My work keep two lines a row. In a
   two-line row the labels that fit stay and "+n" stands for the rest (they went as a whole before). Chosen custom
   fields keep their room as long as one label stays. A row shows two faces and then "+n". A group by priority has the
   priority's icon in its head.
2. **A view's header is: switcher, name, tools, then the primary action at the right end** (the board's "…" stands
   before New issue). The tab order follows. Epics and Milestones have the Issues page's column (at most 104rem), so the
   name and the primary stand at the same place on every tab. On a phone a page without a filter bar (Epics, Milestones,
   Trash, Import CSV) says its name in the second row, after the switcher, so its actions stay beside the project's
   name. A header that is only a name (Dashboards, Labels) starts on the page's edge.
3. **A page says which column it has** (`data-list="rows"` or `"table"` on its section), so header and content have it
   while the page loads, fails or is empty. Trash and Import CSV have the table's column. My work, Projects and Search
   take the 72rem column of Inbox and Agents (`.page-column`).
4. **Custom fields that lose their column show under the title** as "Name: value", in place of the description, where a
   chosen field has a value. The Updated age hides while the Updated date shows. Lists that show start or updated dates
   drop their columns sooner, at 116, 102 and 88rem.
5. **A selected row is tinted, with the accent bar.** The bulk bar stays at the top; when it comes or goes the page
   scrolls by its height, so the row under the pointer stays there, unless focus moves: after a bulk edit the changed
   row that takes focus comes into view. Clear selection stands at the bar's head, away from Move to trash.
6. **A backlog drop lands where the line is drawn**, before or after a row by the half it is dropped on. The note above
   the backlog names dragging and Alt with the arrows; on touch, where neither exists, it is not drawn.
7. **Filter chips keep their place and focus.** The popover of a new filter stays open through its first pick, and a
   chip whose names are not loaded shows a bar and not "Unknown". Add a filter lists a project's own fields under
   "Custom fields".
8. **Save as view… is always in reach** at the foot of View options. The line above it, which scrolls with the choices,
   says that a saved view's page has Export CSV. Somebody who may not share a view is told so,
   without a choice of one. Save to view, beside a changed filter, is outlined: New issue is the filled button.
9. **An empty list is one block** (`EmptyState`): an icon, a sentence, why it is empty and at most one outlined action.
10. **Load more in a grouped list keeps the reader's place** and says how many issues came, since most of them are out
    of sight.
11. **New project on the Projects page is outlined**: the page leads with the reader's work. On a phone an issue's title
    takes two lines there before it is cut.
12. **A link to an issue is ink with a muted key** in Trash, table displays, search, the timeline and the agenda.

## Alternatives not taken

- Table rows for saved lists: it would change every saved list, so it is a question for the operator.
- Docking the bulk bar at the bottom at every size: the larger change, and it amends ADR 0176 §7 further.
- Arrow keys or j and k between rows, and editing in place in the table: new behaviour, listed as follow-ups.
- On a phone, the count outside the scrolling row: ADR 0176 §8 stays.

## Consequences

- The Issues page looks as approved, but for the points above and the shared controls of ADR 0187.
- Clearing a selection at the very top of a page cannot be made up for by scrolling: there the list still moves up.
- Baselines of all lists and of every project header change.

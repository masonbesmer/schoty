# ADR 0183 — Issues page: table rows with the description under the title

- Status — Accepted
- Date — 2026-12-23
- Amended by — ADR 0189 (Updated age hides while the Updated date shows; chosen custom fields show under the title where
  their column drops);
  ADR 0198 (saved list views, My issues and All issues too; values are changed in their cells)
- Amends — ADR 0165 (two-line rows), for the project's Issues page only
- Evidence — operator review of the Backlog mode of a project whose issues carry few properties: "really wish the
  backlog showed more information about the tickets". Three designs were shown on a seeded instance (a richer second
  line; that plus a description line; a table). The operator chose the table "but with the description", 2026-12-23

## Context

With ADR 0165 a row's second line shows the key and whatever properties are set. A backlog of issues with no labels,
assignees or dates therefore shows a title and a key in 3.75rem, and nothing says how old an issue is or what it is about.

## Decision

`IssueRows` takes `layout="table"`; the project's Issues page (All, Active, Backlog) passes it. Other lists (My work,
an epic's children, saved list views, workspace lists) keep the rows of ADR 0165.

1. A row is the priority mark, the key, then `.row-main`: the title (with Blocked, sub-issue count and checklist) over
   `.row-excerpt`, the first words of the description, faint and at most two lines, drawn only when there is a description.
2. Then one column a property: Type, Status (when not grouped by status), Parent (key; its title in the tooltip),
   Labels (two, then "+n"), Milestone, the chosen custom fields, the `.row-meta` slots of ADR 0165 (start, due,
   updated date, assignees) unchanged, and two always-present ages, Updated and Created ("today", "3d", "5w", "4mo",
   "2y"; the tooltip adds who created it).
3. Type and Labels follow Display properties. Type, Parent, Labels and Milestone are left out when no listed issue has
   a value, so a project that uses none gets no empty columns.
4. A header row above the groups names the columns. It is `aria-hidden`: each cell carries its property's name as
   hidden text, and the list stays a list of links, not a grid.
5. The page column is at most 104rem wide here (72rem elsewhere). Columns drop as the list narrows: milestone and
   custom fields at 92rem, parent and type at 80rem, labels and Created at 68rem; at 52rem the header and all columns
   go and the row takes ADR 0165's shape: the title at the row's edge with the priority mark after it, then a
   `.row-fold` line (in the markup always, hidden while there are columns) of key, status, type, parent, labels,
   milestone and "Updated …" with the dates and avatars at its end, then the description. `.row-meta` is hidden there.
6. At that width a row draws no checkbox until something is selected, so no gutter stands empty: the row menu has
   Select (Deselect once selected), and while a selection is on every row and group header shows its checkbox.

Classes the Playwright suite uses (`.issue-row`, `.row-main`, `.row-title a`, `.row-key`, `.row-meta`, `.row-due`)
keep their meaning. Rows are at least 2.75rem tall. No API change: the description, dates and milestone are already
in the issue list responses.

## Consequences

- The `list-fields-*` and Issues page visual baselines change and need refreshing.
- Milestone, Parent, Updated and Created cannot be turned off under Display properties: `ViewDisplay.columns` has no
  values for them. Adding them is an API change and waits for a request.
- iOS keeps its own list; nothing for it to catch up on.

# ADR 0184 — Issues page: no small grey text

- Status — Superseded by ADR 0186 (2026-12-24), except decision 7 (the Created column name), which stays
- Date — 2026-12-24
- Amends — ADR 0183 (sizes, colours, widths and the page column of the table rows)
- Evidence — operator review of the nightly build (5509070) on a 2000px-wide window, with a screenshot of a backlog of
  172 issues: "the gray text is uncomfortably small, this page needs a redesign for accessibility"

## Context

ADR 0183 set everything but the title in `--text-sm` (12px at the default text size): the key, the description, every
column, the ages, the column names and the group counts, most of it in `--faint`. The contrast passed (4.5:1), but the
size did not read. The description was two lines of 12px text up to 160 characters long, because a project with few
properties gave the title column most of a 104rem page.

## Decision

On the project's Issues page (`.issue-list[data-layout="table"]`):

1. **Nothing under 13px, nothing in `--faint`.** Keys, columns, dates, ages, column names, group counts, the sub-issue
   count, the checklist, Blocked, lozenges, label names and Move to board are `--text-md` (13px) in `--muted`.
   `--faint` is set to `--muted` for the list. Avatar initials are `--text-xs` (11px) and avatars overlap less, so both
   letters show.
2. **The description is prose.** It is `--text-base` (14px, the title's size) in `--muted`, at most two lines and at
   most 75ch wide.
3. **The title is told apart by weight.** It is 600 in `--ink`; nothing else in a row is.
4. **Columns fit 13px.** Key 5.25rem, Type 6rem, Status 8rem, Parent 5.25rem, Labels 13rem, Milestone and custom
   fields 8.5rem, each date 6.25rem, assignees 6.5rem. Rows are at least 3rem tall, the column names' row 2.25rem.
5. **The page column follows the columns.** A list with fewer than two property columns (type, status, parent, labels,
   milestone, custom fields) is at most 84rem wide, so the dates and ages stay near their titles; with two or more
   (`data-wide`) it is at most 112rem. `IssueRows` stores which it was per project (`issues-wide:<project>`, a device
   preference), and the page's skeleton (ADR 0185) takes that width, so the header does not move when the rows arrive.
6. **Columns drop sooner**, so the title keeps about 20rem: milestone and custom fields at 100rem, parent and type at
   88rem, labels and Created at 72rem. The fold at 52rem is unchanged; its line of key and properties is 13px too.
7. **The Created column name goes with its column.** It was matched by position (`.t-age:last-of-type`), which never
   matched in the header row, so between 52rem and 68rem "Created" stood over the Updated ages. Both now carry
   `.t-created`.

Other lists (My work, an epic's children, saved list views) keep ADR 0165's rows and sizes.

## Consequences

- A row with a two-line description is 75px tall (was 65px): about 13 rows in 1000px instead of 15.
- The Issues page visual baselines change and need refreshing.
- The bulk bar's field labels are the app's form labels (12px) and are not changed here.
- iOS keeps its own list; nothing for it to catch up on.

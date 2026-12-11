# ADR 0084 — Quiet chrome: canvas, grouped lists and read-first issues

- Status — Proposed
- Date — 2026-12-11

## Context

On 2026-12-11 the operator compared Schoty 2.0 with the self-hosted Huly tracker and asked: "Notice how much cleaner Huly looks in this view … Copy the design principles to Schoty. Then navigate to both sites' backlogs and do the same. Create ADR and tasks to transition for Version 2.1."

The comparison (docs/evidence/v2.1/ui-comparison-huly.md) found that the two apps have the same density, type size and accent. Huly looks cleaner because it draws less around the data: one quiet panel on a grey page, faint dividers, a short top bar, lists without table headers that show only the properties that are set, and forms that appear only when asked for. Schoty draws a line around every region, keeps quick-add, sort, relation and upload forms open all the time, and writes out empty values ("No priority", "—").

ADR 0072 (palette, type, controls) and ADR 0073 (icons, full issue view, field-by-field saving, actions menu) stand. This ADR changes how much of that is on screen at once.

## Decision

Schoty's web client follows six principles, drawn as Schoty's own design. No Huly icons, fonts, colours or assets are used.

1. **Canvas and panel.** The page background is `--sunken`; the content area is one `--panel` surface with `--radius-lg` corners, inset from the sidebar and top bar. Lines inside the panel use a new `--divider` token (about 6% ink, light and dark) instead of `--line`. `--line` stays for inputs and focusable edges, which still need 3:1 (ADR 0072).
2. **Short top bar.** The top bar keeps the sidebar toggle, logo, search and the Live status. The workspace switcher moves to the top of the sidebar. Theme, Commands and Sign out move into an account menu opened from the person's avatar and name. Each moved control keeps its accessible name, and the account menu is reachable by keyboard and ⌘K.
3. **One toolbar per view.** A project page has the breadcrumb, the title and the view tabs Board · Backlog · Epics · Issues · Milestones (ADR 0083). Trash and Import CSV leave the tab bar for the project's "…" menu (header and sidebar). Below the tabs, one toolbar row holds Filter, the sort/group/display options as one "View options" popover, and the view's own primary action. Board edit actions (Edit columns, View settings, Duplicate) move into the board's "…" menu; "Other boards and views" leaves the bottom of the Board page (the sidebar already lists them).
4. **Grouped rows instead of tables.** The Issues list, the Backlog, Epics children and My work share one row component:
   - one line: priority glyph, key (muted), status icon, title, then only the properties that are set (labels, parent, child progress, blocker, comments), then due date and assignee avatars aligned right;
   - empty values draw nothing; there is no column header row; the checkbox appears on hover, focus or once anything is selected;
   - grouped by status by default, each group a header with the category icon, the status name, the count and a collapse button; collapsed groups are remembered per device; Done and Canceled start collapsed;
   - the `columns=` chooser (docs/06 "List") becomes the display-properties list of View options and keeps its URL form; the table layout stays available as a "Table" display for saved list views.
5. **Forms on demand.** No form is open until it is asked for:
   - quick add is a "+" on each group header (and the toolbar's New issue); it opens an inline title field in that group and closes on Escape or after Enter;
   - in the issue view the description reads as text until clicked or focused; "Add child issue", "Add relation", "Attach files" and "Comment" are buttons that open their form in place; the property column shows label/value rows whose values open the ADR 0073 pickers, with no text inputs at rest;
   - workflow transitions and Approve stay visible buttons in the issue header, since they are the main actions.
6. **Show status once.** A card in a status column and a row in a status group show the category icon only, because the column or group header names the status. Anywhere the status is not named nearby (an ungrouped list, search results, My work) the lozenge stays. Icons keep an accessible name, and the row's accessible label still reads key, title and status.

**Backlog.** The Backlog tab stays (ADR 0083) and uses the shared rows. It shows one group, the backlog, ranked; drag and Alt+ArrowUp/Down still reorder; "Move to board" moves from a visible button on every row into the row's hover/focus actions and the actions menu. The Epic filter becomes a chip in the Filter bar. The empty state is one line with the "+" action. On the Issues tab, backlog issues form a collapsed "Backlog" group with its count, so the Issues tab shows the whole project.

**Alternatives considered.** Folding Backlog into Issues as an "All · Active · Backlog" switch, as Huly does, would change the ADR 0083 tab set, the iOS page picker and the W06 gate in a minor release; it is not done. Bundling IBM Plex Sans is refused by docs/06.

**iOS.** The iOS app keeps native navigation (docs/07). It takes principles 4 to 6: rows without empty values, status shown once inside a status group or board column, and the Backlog sharing the issue-list row.

## Consequences

- Changes are in `styles.css`, `packages/design-tokens` (`--divider`), `Shell.tsx`, `ProjectViews.tsx`, `IssueList.tsx`/`IssueTable.tsx` (a shared row), `Board.tsx`, `IssueDetail.tsx` and `IssueProperties.tsx`. No API, schema or server change.
- Accessible names, roles, keyboard paths and test hooks stay; tests that click a control that moved (Sign out, Theme, Trash, Import CSV, Edit columns) are updated to open its menu first.
- Every visual baseline is refreshed in both themes. axe WCAG 2.2 AA must stay clean, including target size for the hover checkbox and row actions (always shown under `pointer: coarse`).
- Group collapse state is a per-device UI preference (Zustand, docs/06), not URL state; `group=`, `sort=`, `columns=` and `filter=` keep their URL forms, so shared links still work.
- docs/06-web-design.md ("Product experience", "App shell", "Board", "List", "Issue detail", "Project pages") and docs/07-ios.md change with the work.
- Partly replaces ADR 0072's "Shell" (top bar contents, white canvas) and "Board and lists" (status lozenge on every card). The rest of ADR 0072 and all of ADR 0073 stand.

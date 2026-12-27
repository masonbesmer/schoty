# ADR 0084 — Quiet chrome: canvas, grouped lists and read-first issues

- Status — Accepted 2026-12-18 (operator review)
- Date — 2026-12-11
- Amended by — ADR 0189 (a backlog drop lands on the drawn line; Save as view… is the foot of View options);
  ADR 0198 (saved list views are the Issues page's table; the Table display is gone; the row menu opens property popups)

## Context

On 2026-12-11 the operator compared Schoty 2.0 with the self-hosted Huly tracker and asked: "Notice how much cleaner Huly looks in this view … Copy the design principles to Schoty. Then navigate to both sites' backlogs and do the same. Create ADR and tasks to transition for Version 2.1."

The comparison (docs/evidence/v2.1/ui-comparison-huly.md) found that the two apps have the same density, type size and accent. Huly looks cleaner because it draws less around the data: one quiet panel on a grey page, faint dividers, a short top bar, lists without table headers that show only the properties that are set, and forms that appear only when asked for. Schoty draws a line around every region, keeps quick-add, sort, relation and upload forms open all the time, and writes out empty values ("No priority", "—").

On 2026-12-11 the operator also ruled: "Disregard previous ADR if this has new findings that contradict old ADRs, and disregard the iOS app for now until we are satisfied with the web view." So where this ADR and an earlier one disagree, this ADR wins, and the iOS app is out of scope (AGENTS.md, "iOS change freeze").

## Decision

Schoty's web client follows six principles, drawn as Schoty's own design. No Huly icons, fonts, colours or assets are used.

1. **Canvas and panel.** The page background is `--sunken`; the content area is one `--panel` surface with `--radius-lg` corners, inset from the sidebar and top bar. Lines inside the panel use a new `--divider` token (about 6% ink, light and dark) instead of `--line`. `--line` stays for inputs and focusable edges, which still need 3:1 (ADR 0072).
2. **Short top bar.** The top bar keeps the sidebar toggle, logo, search and the Live status. The workspace switcher moves to the top of the sidebar. Theme, Commands and Sign out move into an account menu opened from the person's avatar and name. Each moved control keeps its accessible name, and the account menu is reachable by keyboard and ⌘K.
3. **One toolbar per view.** A project page has the breadcrumb, the title and the view tabs Board · Issues · Epics · Milestones (see "Backlog" below). Trash and Import CSV leave the tab bar for the project's "…" menu (header and sidebar). Below the tabs, one toolbar row holds Filter, the sort/group/display options as one "View options" popover, and the view's own primary action. Board edit actions (Edit columns, View settings, Duplicate) move into the board's "…" menu; "Other boards and views" leaves the bottom of the Board page (the sidebar already lists them).
4. **Grouped rows instead of tables.** The Issues page in all three modes, an epic's children and My work share one row component:
   - one line: priority glyph, key (muted), status icon, title, then only the properties that are set (labels, parent, child progress, blocker, comments), then due date and assignee avatars aligned right;
   - empty values draw nothing; there is no column header row; the checkbox appears on hover, focus or once anything is selected;
   - grouped by status by default, each group a header with the category icon, the status name, the count and a collapse button; collapsed groups are remembered per device; Done and Canceled start collapsed;
   - the `columns=` chooser (docs/06 "List") becomes the display-properties list of View options and keeps its URL form; the table layout stays available as a "Table" display for saved list views.
5. **Forms on demand.** No form is open until it is asked for:
   - quick add is a "+" on each group header (and the toolbar's New issue); it opens an inline title field in that group and closes on Escape or after Enter (ADR 0206: it now stays open after Enter, has a type picker, and the Backlog mode adds a "Create issue" row at its foot);
   - in the issue view the description reads as text until clicked or focused; "Add child issue", "Add relation", "Attach files" and "Comment" are buttons that open their form in place; the property column shows label/value rows whose values open the ADR 0073 pickers, with no text inputs at rest;
   - workflow transitions and Approve stay visible buttons in the issue header, since they are the main actions.
6. **Show status once.** A card in a status column and a row in a status group show the category icon only, because the column or group header names the status. Anywhere the status is not named nearby (an ungrouped list, search results, My work) the lozenge stays. Icons keep an accessible name, and the row's accessible label still reads key, title and status.

**Backlog.** As in Huly, the backlog is a mode of the Issues page, not a page of its own. The Issues toolbar ends with a segmented control **All · Active · Backlog** (`mode=all|active|backlog` in the URL, `all` omitted):
- **All** shows every live issue, grouped by status; the Backlog, Done and Canceled groups start collapsed and show their counts.
- **Active** shows issues in the `todo` and `active` categories.
- **Backlog** shows one expanded group, the backlog, in backlog rank. Only this mode can be reordered (drag, Alt+ArrowUp/Down), and only while no other filter or sort is set. "Move to board" is in each row's hover/focus actions and its "…" menu. The "+" on the group header adds an issue to the backlog. The empty state is one line with that "+" (ADR 0206 adds the foot's "Create issue" row under it).
- The Epic filter becomes an Epic chip in the Filter bar on the board and the Issues page (`epic=` unchanged).
- The backlog's data rules from ADR 0083 are kept: backlog-category issues, ranked with the default board, "Move to board" through a valid transition into the first `todo` column.
- `tab=backlog` links open Issues in Backlog mode. The sidebar's per-project pages become Board, Issues, Epics, Milestones.

**Saved views (V21-9).** On 2026-12-11 the operator asked why a project can have a second board ("Why can I make another board under the same project? What purpose does that serve?") and chose to treat them as saved views, as Huly does. A board other than the project's default board is a named filter, sort and display over the project's issues. The web client shows it that way:
- A view tied to one project (`scope=project`, or a filter of kind `project`) is listed under that project in the sidebar, after Board · Issues · Epics · Milestones. Opening it keeps the project expanded and marks the view current. Views that are not tied to one project stay in a sidebar section named **Views**, shown only when there is one. **G then B** now focuses the first project link.
- A view is created from **View options → Save as view…** on the project's Board and Issues pages. The dialog asks for a name and "Visible to" (Only me / Everyone in the project). On the Board page it copies the default board (columns included) and saves the current filter, Epic chip and sort into the copy. On the Issues page it saves a list view with the current mode, filter, Epic chip, sort, grouping and display properties.
- The standalone **New board** button, the **New project board** item of the board's "…" menu and the "New board" dialog are removed. Duplicate, View settings and Edit columns stay in the view's "…" menu.
- No API change: saving uses the existing duplicate, create and update calls on saved views. Existing boards keep working and appear under their project.

**Type.** Huly's bundled IBM Plex Sans is not adopted: both apps use 14px text and the same density, so the font is not what makes Huly look cleaner, and docs/06 requires the system font stack.

**iOS.** Not in scope. The iOS app is frozen until the operator lifts the freeze; the web client may move ahead of it. When the freeze lifts, a separate decision says which of these principles the iOS app takes.

## Consequences

- Changes are in `styles.css`, `packages/design-tokens` (`--divider`), `Shell.tsx`, `ProjectViews.tsx`, `IssueList.tsx`/`IssueTable.tsx` (a shared row), `Board.tsx`, `IssueDetail.tsx` and `IssueProperties.tsx`. No API, schema or server change.
- Accessible names, roles, keyboard paths and test hooks stay; tests that click a control that moved (Sign out, Theme, Trash, Import CSV, Edit columns) are updated to open its menu first.
- Every visual baseline is refreshed in both themes. axe WCAG 2.2 AA must stay clean, including target size for the hover checkbox and row actions (always shown under `pointer: coarse`).
- Group collapse state is a per-device UI preference (Zustand, docs/06), not URL state; `group=`, `sort=`, `columns=` and `filter=` keep their URL forms, so shared links still work.
- docs/06-web-design.md ("Product experience", "App shell", "Board", "List", "Issue detail", "Project pages") changes with the work. docs/07-ios.md does not change while iOS is frozen.
- **Supersedes, where they conflict:**
  - ADR 0072: "Shell" (white canvas, top bar contents) and "Board and lists" (a status lozenge on every card and row). Its palette, type, control sizes and its iOS section as history stand.
  - ADR 0073: the issue view's always-open forms. Icons, the full-page issue view, field-by-field saving and the actions menu stand.
  - ADR 0083: the Backlog tab and its place in the tab order (Backlog is now a mode of Issues), the Epic `<select>`, the list of other boards under the default board, and the per-project Backlog page in the sidebar. Its data rules for the default board, backlog rank, Move to board and epics stand.
  - Earlier ADRs keep their text as history; read this ADR first.
- **Web and iOS differ** until the freeze lifts: iOS 2.0 keeps the ADR 0083 tabs and the ADR 0072 lozenges. No API change, so iOS 2.0 still works against a 2.1 server.

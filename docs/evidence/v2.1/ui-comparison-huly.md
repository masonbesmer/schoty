# Schoty 2.0 vs. Huly Tracker: project, issue and backlog views

Date: 2026-12-11. Research note, not specification. Follows docs/evidence/v1.1/ui-comparison-huly.md, which v1.2 (ADR 0073) acted on.

**What was compared**
- **Schoty**: 2.0.0 at schoty.latte.cx, workspace "Night City", project Moonlink (4 issues, empty backlog). Board, Backlog, Issues and the issue view (MOON-3).
- **Huly**: Platform 0.7.426 at kanban.latte.cx, workspace "Night City", Tracker, project Moonlink (about 245 issues, 172 in Backlog). Issues list, board view, view options, Backlog tab and the issue view (MOON-236).
- Both seen at 1440×900, light theme. Nothing was created or changed. Huly's view mode was switched to board and back to list.

## 1. Why Huly reads as cleaner

Both apps are dense, 14px, and use about the same blue. The difference is how much *chrome* surrounds the data.

| | Schoty 2.0 | Huly |
|---|---|---|
| Page | Everything on white; every region separated by a `#dcdfe4` line | Grey page (`#F1F1F4`); the content is one white panel with rounded corners; dividers are `rgba(0,0,0,.06)`, barely visible |
| Top bar | Logo, workspace `<select>`, wide search box, Live, Commands, theme `<select>`, name, Sign out | Search icon, clock and settings gear only; account and workspace live in the left rail |
| Page header | Breadcrumb, H1, a tab bar mixing views with actions (Trash, Import CSV), then a second H2 for the view, then buttons | One toolbar row: view-mode icons (list / board), ordering, display options, title; a second row with Filter, search and All · Active · Backlog |
| Forms | Open all the time: quick-add input and button above lists, Sort/Group/Columns selects, relation picker, file input, comment box | Hidden until asked for: "+" in a group header, icon buttons, "Add sub-issue" as a text link |
| Empty values | Written out: "No priority" (bold), "—", "Type: Task" on every row | Left out, or a faint placeholder icon |
| Status | Uppercase lozenge, repeated inside a column that already names the status | Small category icon; the name is in the group or column header |

## 2. Issues list

- **Schoty**: a table with a header row, a checkbox column, Key, Title, Type, Status, Priority, Due. Every cell is filled, so blank data still takes ink. Grouping is off by default.
- **Huly**: no header row. Grouped by status, each group a tinted header with icon, name, count, collapse arrow, and on hover "+" (new issue in this status). A row is one line: priority bars, key (muted), status icon, title, then only the properties that are set (sub-issue progress, comments, parent, labels), then estimate, date and avatar aligned right. Rows are 44px.
- **Takeaway**: rows that show only what is set; status grouping with collapsible, counted headers; column headers gone in favour of an aligned right-hand meta area.

## 3. Board

- **Schoty**: three buttons above the board (Edit columns, View settings, Duplicate), the Sort and Epic selects, and below the board a "Link to this board / Other boards and views / New project board" block. Cards: title, type icon, status lozenge, key and "…" at the foot.
- **Huly**: no buttons above the board; the same toolbar as the list (the board is a view mode). Column headers are tinted by status category. Cards: key and parent at the top, title, a row of property chips, then estimate and counts at the foot.
- **Takeaway**: board actions behind the view-options control; no status lozenge on a card inside its status column; other boards reachable from the sidebar, not from a block under the board.

## 4. Backlog

- **Schoty**: its own tab with an H2 "Backlog · 0 issues", an Epic `<select>`, a permanent "Quick add to MOON" input with Add and "New issue…" buttons, then the ranked list or "The backlog is empty."
- **Huly**: not a separate page but a mode of the Issues page (All · Active · Backlog). In All, Backlog is a collapsed group with its count (172); in Backlog mode it is the only group, expanded, with the same rows as the rest of the list.
- **Takeaway**: the backlog should look exactly like the Issues list (same rows, same group header, same toolbar) and differ only in what it shows and that it can be reordered. Quick add moves into the group header.

## 5. Issue view

- **Schoty**: title, then a row of buttons (Start, Approve, Watch issue), a bordered description box, "New child issue… / Set parent…" buttons, a Relations form (select, key input, Add relation), an Attachments file input, Activity tabs and a comment box. The property column uses text inputs ("Add...") for assignees and labels.
- **Huly**: parent breadcrumb chip, title, the description as plain text until clicked, a row of small icon actions (attach, link, table, mention, emoji), "Add sub-issue" as a link, Activity. The property column is label/value rows (Status, Priority, Created by, Assignee, Labels, Component, Milestone, Estimation); each value opens a picker.
- **Takeaway**: read mode first, edit on demand. Every always-open form becomes a button or link that opens it in place.

## 6. Where Schoty should not copy Huly

- Icon-only controls without text or tooltip (v1.1 note, 2.1). Schoty keeps an accessible name and a tooltip on every icon button.
- Status shown by icon alone outside a labelled group (WCAG 1.4.1, docs/06 "color never sole status signal"). In a status-grouped list or a board column the header names the status; elsewhere the name stays visible or is read out.
- Bundled fonts (docs/06 requires the system font stack) and Huly's icons, colours or logo.
- The world clock, the tab strip and the second rail: chrome without a Schoty use.

# Schoty vs. Huly Tracker: UI comparison

Date: 2026-12-06. Research note, not specification.

**What was compared**
- **Schoty**: `develop` at `ec70b72`, with the V11-0 Jira-style redesign (ADR 0072).
  - Seen live at `http://localhost:18090`, signed in with the seed fixture account (Northwind Labs data).
  - Also read from the source in `apps/web/src/`.
- **Huly**: Platform 0.7.426, self-hosted at kanban.latte.cx, workspace "Night City", Tracker app, Moonlink project.
  - Seen live in a browser at 1280×860, light and dark.
  - Nothing was created or changed. The New issue and New milestone dialogs were opened and closed without saving.

Legend: **+** is a strength, **−** is a weakness, **=** is a neutral difference.

---

## 1. At a glance

| Area | Schoty | Huly Tracker |
|---|---|---|
| Overall feel | Clean, text-first, Jira-like. Few icons, lots of words | Dense, icon-first, Linear-like. Many small icon buttons |
| Shell | Top bar, then a resizable left sidebar, then the page, with an optional issue side panel | Browser-style tab strip, a narrow app icon rail, a module nav panel, the page, and a right utility rail |
| Scope | Issue tracker with agents, approvals, Git, automations, dashboards | One app inside a suite (chat, docs, drive, HR, recruiting, office/video, planner and more) |
| Issue open | Side panel next to the list (split view) | Takes over the content area as a full page; properties sit in a toggleable aside |
| Editing model | A form plus an explicit **Save changes** button. Status changes only through workflow transition buttons | Every field is a chip or picker that saves instantly. Status is a picker |
| Create issue | Inline quick add, or the "New issue…" modal. Only from a project page | Global **New issue** split button (also Create project and Import). Chip-based modal that keeps drafts |
| Views | Project list (table); saved views as Board or List; Calendar; Timeline; Dashboards | List or board toggle per page, with tabs (All / Active / Backlog) |
| Filtering | Sort plus a milestone filter on the project list. No filters on boards or views | Filter menu with 17 fields, each a searchable multi-select |
| Grouping | List views only (status, assignee, priority, project, label, custom field) | 12 grouping fields plus a second level ("Then"), with show-empty, hide-archived and use-colors toggles |
| Column chooser | Saved list views only. The project list is fixed | Per-view toggles for 16 fields, with Restore defaults |
| Context menu | None (the browser's own menu) | Rich right-click menu with about 25 actions, the same as the issue's "…" menu |
| Shortcuts | ⌘K palette, Alt+Arrow to move cards, arrow keys in pickers | ⌘K palette with listed shortcuts: `C` new issue, `G then E/A/B/C/M` navigation, ⌘A select all |
| Fonts | System font stack, 14px | IBM Plex Sans and IBM Plex Mono (bundled), 14px, user-adjustable font size |
| Icons | None. Text glyphs only (⇈ ↑ = ↓ × ◆ ✓) | Full line-icon set. Project icons can be emoji or coloured glyphs |
| Primary colour | `#0c66e4` (Atlassian blue), plus 8 user accents | `#205DC2` buttons, `#377AE6` links |
| Status colour | Grey uppercase lozenge for every status | Coloured status icon per category, and tinted group headers |
| Theme options | System / Light / Dark, plus accent colour | System / Light / Dark, Font size, Emoji style, Language |
| Toasts | None. Feedback is inline | Not seen in this pass (nothing was saved) |
| Real-time | "Live" indicator, plus "Also viewing" presence on an issue | Presence dot on the avatar; live updates implied, no indicator |

---

## 2. Layout and shell

### 2.1 Top of the screen
| | Schoty | Huly |
|---|---|---|
| Structure | One white top bar, not sticky | Thin tab strip like a browser (current page tab, plus "+" for a new tab) |
| Left items | "S" logo and "Schoty", then the organisation `<select>` | The page title in the tab |
| Search | Wide search box in the bar, with live suggestions (8) | Magnifier icon that opens the command palette |
| Right items | Live dot, "Commands ⌘K", theme `<select>`, user name, "Sign out" | Search, video (Office), world clock ("Chicago 12:03"), settings gear (theme/font/emoji/language) |

- **Schoty +** Everything is labelled in words. Search is always visible. Sign out is one click.
- **Schoty −** It spends horizontal space on things used rarely (theme select, sign-out). Organisation switching is a plain native select.
- **Huly +** In-app tabs let you keep several issues or pages open. The bar is compact.
- **Huly −** Icons have no labels. A world clock in the chrome is noise for most users.

### 2.2 Left navigation
| | Schoty | Huly |
|---|---|---|
| Levels | One sidebar, 176–480px, resizable from the keyboard | Two levels: a 40px **app rail** (workspace badge, collapse toggle, Inbox with red dot, Planner, Office, Tracker; at the bottom the app picker, Help and avatar), then a **module panel** |
| Module panel content | Personal (My work, Inbox with badge, Approvals with badge, Agents, Dashboards); Projects (key chip and name); Boards and views (saved views, "New board"); Settings | "Tracker" title, the **New issue** split button, My issues, All issues, All projects, Labels, then "Your projects" (collapsible, with "+"). Each project expands to Issues, Components, Milestones, Templates, and has a "…" menu on hover |
| Collapse | Only under 650px, behind a "Menu" button | The panel collapses to the rail at any width (hamburger) |
| Current page | Tinted background, accent text and a 3px inset bar | Grey fill |
| Footer | None | Help & Support and the version (0.7.426) |
| Project identity | Accent-coloured key chip (`MOB`, `WEB`) | Emoji or coloured house icon, name in small caps |

- **Schoty +** Badges for unread items and pending approvals. Saved boards sit at the top level. The project key chip is a good identifier.
- **Schoty −** You can't collapse the sidebar on desktop. No favourites. A project has no sub-pages in the nav. Milestones and Templates are buried in Settings.
- **Huly +** Each project's sub-pages are one click away. Global "All issues" and "My issues". Project emoji make projects easy to tell apart.
- **Huly −** Four sub-items per project make the tree long; with five projects it scrolls. Two nav columns cost about 280px.

### 2.3 Content area
- **Schoty:** content sits right on the white background. The `<h1>` and breadcrumb ("Projects / Mobile App") come first, then tabs ("Issues / Trash / Import CSV", or "Board / Calendar / Timeline" plus Export CSV).
- **Huly:** content sits in a white card with rounded corners (8px) on a grey `#F1F1F4` page. The page header has a toolbar first: list/board toggle, view ordering, view options, then the title with its icon and a "…" menu. The second row has Filter, search and segmented tabs.
- **=** Huly's floating card gives clearer edges. Schoty is flatter and closer to Jira.
- **Schoty −** On the project page the heading "Issues" repeats right next to the "Issues" tab.

### 2.4 Right side
- **Schoty:** an issue side panel, 320–900px, resizable. Under 900px it stacks below the list.
- **Huly:** a permanent right rail with Calendar and Office icons that open side panels. Issue properties are a separate aside inside the issue page.

---

## 3. Information architecture and pages

| Page type | Schoty | Huly |
|---|---|---|
| Home | Org home: grid of project cards | No dashboard; lands on Tracker issues |
| My stuff | **My work**: Overdue, Due today, Next 7 days, Later, Recently created by you | **My issues**: tabs Assigned, Active, Backlog, Created, Subscribed |
| All issues across projects | No (saved views can span projects) | **All issues**, with the same toolbar |
| Project list | Org home cards | **All projects**: table with members (avatars), default assignee, date, "Join" for projects you're not in, total count; table/list toggle |
| Labels | Settings only | **Labels** page in the nav |
| Components | ✗ Not in the product | Per project |
| Milestones | Inside project settings; shown on the Calendar and Timeline (◆) | Per project page: tabs All / Planned / Active / Done, "+ Milestone" dialog (name, description, status, target date) |
| Templates | Inside project settings; chosen in the New issue modal | Per project page, "+ Template" |
| Trash | Per-project Trash tab with Restore | Not seen ("Hide archived" toggle and Delete exist) |
| Calendar | ✓ Month/week, drag to reschedule | In the Planner app (the rail), not the Tracker |
| Timeline / Gantt | ✓ Dependency arrows, milestone lines, zoom, reschedule preview | ✗ Not in the Tracker |
| Dashboards | ✓ 12-column grid with widgets | ✗ |
| Inbox | Unread toggle, Kind filter, mark all read, notification settings table | Grouped by issue with unread count badges, an event timeline per issue, a preview pane on the right, All/Issues filter |
| Approvals / Agents | ✓ Unique to Schoty | ✗ (agents act as ordinary users, e.g. "Claude AI") |
| Import / export | CSV import (project); CSV export (view); Markdown export (issue) | "Import" in the New issue split menu |
| Public sharing | Public read-only boards (`/p/<token>`) | "Public link" per issue |

---

## 4. Issue list

| Aspect | Schoty project list | Huly list |
|---|---|---|
| Form | Fixed table: checkbox, Key, Title, Type, Status, Priority, Due | Grouped rows, no table header |
| Grouping | None on the project list (saved list views can group) | By status by default. Group bars are coloured by category (In Progress blue, Done green, others grey), collapsible, with counts |
| Row content | Key, title link, type word, grey status lozenge, priority glyph and word, ISO due date | Priority bars, ID, status icon, title, **parent breadcrumb** ("› Traefik ingress…"), **sub-issue progress ring** ("4/18"), comment count, label chips with colour dots, estimate ring ("0h"), date ("Nov 22"), assignee avatar, drag handle, unread blue dot |
| Inline edit | None in rows; open the panel to edit | Every icon or chip opens a picker in place |
| Selection / bulk | Checkboxes and a bulk bar (priority, status, label, milestone, due, trash) | ⌘A select all (shortcut); right-click actions |
| Paging | "Load more", 50 at a time | Whole groups load; collapsed groups show counts (Backlog 173) |
| Dates | `2026-12-09` (ISO) | `Nov 22` (short, relative style) |
| Checklist progress | Bar and "2/3" from the description's checklist | Sub-issue progress ring |
| Unread signal | None per row | Blue dot per row |

- **Schoty +** The table is easy to scan and has a clear column header. Bulk edit gives a result summary per issue. Accessible table markup.
- **Schoty −** No grouping or column choice on the main project list. With the issue panel open, the table squeezes until titles wrap to three lines and dates break mid-value (`2026-` / `11-30`). Status gives no colour cue.
- **Huly +** Very high information density. Parent context and progress are visible without opening anything. In-place edits.
- **Huly −** Titles truncate early. Empty "0h" estimates and empty assignee icons are noise. Category-tinted bars take a lot of vertical space.

---

## 5. Board

| Aspect | Schoty | Huly |
|---|---|---|
| Column header | Small-caps name and count on a grey column | Tinted header bar (category colour), status icon, name, count |
| Card content | Title; status lozenge and priority; due date; checklist bar; key at the foot | Status icon, ID, parent breadcrumb, assignee avatar; title; priority, component and milestone chips (each editable); estimate; comments and attachments counts |
| Card actions | "Move…" button on hover or focus opens a column/position dialog; Alt+Arrow keys | Drag; right-click menu; in-place chips |
| Toolbar | Edit columns, View settings, Duplicate; Export CSV; quick add (project-scoped views only) | Same toolbar as the list, plus a type selector ("Issue"); Filter; tabs |
| Columns | Custom columns mapped to statuses; "Unmapped" column; default drop column | One column per status |
| Swimlanes | ✗ | Not seen (grouping applies) |
| Backgrounds | 10 presets or an uploaded image | ✗ |
| Paging | 100 cards per column, "Load more" | All |

- **Schoty +** Flexible column-to-status mapping. Keyboard-accessible moves with live announcements. Board backgrounds. A fixed card height keeps the board calm.
- **Schoty −** Cards show no assignee, labels or type. No filters. The hover "Move…" button **overlaps the card title** (seen on MOB-6 in light and dark). Nothing can be edited on the card itself.
- **Huly +** Cards are mini-editors. The parent breadcrumb gives context.
- **Huly −** Cards are tall and busy, with three grey chips even when empty ("No component", "Milestone"). Board counts differed from list counts (Backlog 166 vs. 173), because of the sub-issue display setting.

---

## 6. Issue detail

| Aspect | Schoty | Huly |
|---|---|---|
| Container | Side panel next to the list, which stays visible | Full content area (× to close); the list is hidden |
| Header | `MOB-2` in monospace, then the title; × close | Breadcrumb `Project › Parent / ID (Issue)`; icons: … menu, copy link, settings, layout, properties-aside toggle |
| Parent | Not shown; can't be set | Parent chip with sibling count and arrows to step through siblings |
| Title | Field in the form | Edits in place as a large heading |
| Facts | Box: Project, Type, Status, Updated (full timestamp) | Aside: Status, Priority, Created by, Assignee, Labels, Component, Milestone, Task type, Estimation, Spent time, Remaining time, Collaborators, **State history** (time in each status) |
| Status change | Workflow transition buttons ("Complete", "Cancel"), blocker acknowledgement | Status picker |
| Approvals | ✓ Section with "Approve" | ✗ |
| Description | Tiptap rich text (headings, lists, task checklists) | Rich text with a toolbar (attach, video, table, @mention, emoji, +) |
| Sub-issues | Read-only child list; created only by AI "Suggest subtasks" | "+ Add sub-issue" right in the page |
| Relations | ✗ in the web UI (the API has them) | Add relation, Relations, Blocked by / Related to |
| Attachments | ✗ in the web UI (the API has them) | ✓ Attach in the description and in comments |
| Activity | Comments only (flat, plain text) | **Activity** feed of comments and events ("New issue", status changes), with a filter (All) and settings |
| Comment composer | Plain textarea | Rich composer: attach, video, @mention, emoji |
| Comment edit / delete | ✗ | ✓ (via the activity item) |
| Watching | "Watch issue" button | Collaborators list (subscribed automatically) |
| AI / Git / agents | AI assist, agent runs, Git links (PR, commit, branch), plugin links | ✗ ("Repository" filter exists for GitHub integration) |
| Presence | "Also viewing" | ✗ seen |
| Save model | Explicit "Save changes"; on a 412 conflict, choose overwrite or discard | Autosave per field |
| Export | Download as Markdown | Copy ID / title / URL, Public link |

- **Schoty +** Keeps list context. Workflow enforcement and approvals are visible. Conflict-safe saving. Agents and Git live in the issue.
- **Schoty −** Long vertical stack: Watch, transitions, approvals, form, children, references, AI, agents, Git, plugins, comments. Lots of white space between the buttons at the top. Native date and select controls look out of place next to the design. Full timestamps are hard to read.
- **Huly +** The properties aside is compact. In-place editing. A real activity timeline with state history. Sibling navigation.
- **Huly −** Opening an issue hides the list, so triage means bouncing back and forth. The properties aside starts collapsed at this width and overlays the description. Header icons have no labels.

---

## 7. Creating things (dialogs)

### New issue
| | Schoty | Huly |
|---|---|---|
| Entry points | Inline quick add on the project page and project-scoped boards; "New issue…" button | Global **New issue** button in the nav (always visible); `C` shortcut; context menu "New related issue" / "Add sub-issue…" |
| Layout | Stacked labelled fields: Template, Title, Type, Priority, Due date, custom fields, Description (plain text) | Header chips (Project › Template › "New issue" › Type); big borderless title; rich description; a row of property chips (status, priority, assignee defaults to you, labels, component, estimate, milestone, due date, parent); attach icon; "Create issue" disabled until there's a title |
| Drafts | ✗ | ✓ The nav button changes to **"Resume draft"** while a draft exists |
| Width | 36rem | About 450px, centred |

- **Schoty +** Explicit labels; the template comes first.
- **Schoty −** You can't create from global views. Plain-text description at creation. No assignee or labels at creation.
- **Huly +** Fast, chip-driven, keyboard-friendly, keeps drafts.
- **Huly −** Chips hide their labels until filled. The draft state appeared just from opening and closing the dialog.

### Other dialogs
- **Huly:** New milestone (project chip, name, description, status, target date). Template. Create project. Import.
- **Schoty:** about 20 dialog types. Commands, New board, Move, Choose a transition, Open blockers, Board columns, View settings, Reschedule, Dates, Run agent, AI summarize/subtasks, Milestone, Release, Release notes, Template, Recurring issue, Field, Delete dashboard, Confirm password.
- **Schoty =** Every dialog is the same native `<dialog>` (focus trap, Escape, ×, dark backdrop `rgb(9 30 66/.54)`).
- **Huly** dialogs are lighter: soft shadow, light grey backdrop.

---

## 8. Filter, group, sort and view options

| Control | Schoty | Huly |
|---|---|---|
| Filter fields | Milestone (project list only) | Task type, Status, Priority, Created by, Assignee, Component, Milestone, Modified by, Labels, Identifier, Title, Blocked by, Related to, Repository, Modified date, Created date, Due date |
| Filter UI | Native select | Popup menu, then a submenu with search and multi-select list with status icons |
| Grouping | List views: none / status / assignee / priority / project / label / custom field | Status, Task type, Assignee, Priority, Project, Component, Milestone, Created by, Modified by, Estimation, Remaining time, Spent time, None, **plus a second-level "Then"** |
| Sorting | Created, Recently updated, Priority, Due date, Title | Modified date, Status, Task type, Priority, Created date, Due date, **Manual**, Estimation, Remaining, Spent |
| Toggles | – | Sub-issues, Show empty groups, Hide archived, Use colors |
| Columns | Saved list views only: key, title, type, status, priority, assignees, labels, start, due, updated | 16 toggles, per view, Restore defaults |
| Quick tabs | – | All / Active / Backlog (project); Assigned / Active / Backlog / Created / Subscribed (My issues) |
| Where it's set | "View settings" dialog (saved per view; visibility personal/team/project/org) | Popovers in the toolbar, applied instantly |

- **Biggest functional gap:** Schoty has no ad-hoc filtering on boards or views, and no way to edit a saved view's filter.

---

## 9. Context menus, bulk actions, keyboard

- **Right-click.**
  - Schoty: none.
  - Huly: Open, Open in new tab, Add time report, Status ▸, Priority ▸, Assignee ▸, Component ▸, Milestone ▸, Labels, Set due date…, Copy ID / title / URL, Add relation, Add sub-issue…, Set parent…, Unset parent, New related issue, Move to project, Relations, Duplicate, Public link, Delete.
- **Command palette.**
  - Schoty ⌘K: go to project / view / trash / settings sections, switch theme, account, "Search for …".
  - Huly ⌘K ("Search or run a command…"): grouped by Office, Inbox, Planner, Tracker, General and Navigation, with the shortcut shown next to each command. Type `/` to list commands.
- **Single-key shortcuts.**
  - Schoty: none.
  - Huly: `C` new issue; `G` then `E` / `A` / `B` / `C` / `M` for issues, active, backlog, components, my issues; ⌘A select all; ⌘D / ⌘E microphone / camera.
- **Accessibility keys.** Schoty is stronger: Alt+Arrow card moves with screen-reader announcements, keyboard splitters, a calendar grid you can drive from the keyboard, native dialog focus trapping.

---

## 10. Popups and feedback

| Kind | Schoty | Huly |
|---|---|---|
| Modals | Native `<dialog>`, 36rem, heavy navy backdrop | Custom cards, light backdrop, chip headers |
| Dropdowns | Native `<select>` almost everywhere; custom combobox for people and labels (chips with ×) | Custom popovers everywhere, with icons and a search box |
| Popovers | Search suggestions only | View options, ordering, filter, and every property picker |
| Confirmations | Native `confirm()` in about 18 places | Not exercised |
| Toasts | ✗ (inline notices, `role=status`) | Not seen in this pass |
| Tooltips | Native `title` attributes | Not inspected (icons rely on them) |
| Disclosures | `<details>` in admin | Collapsible groups and project tree |

- **Schoty −** Native selects, dates and `confirm()` look like the operating system, not the app, especially in dark mode.
- **Schoty +** They are robust and accessible for free.

---

## 11. Visual theme

### 11.1 Colour tokens (light)
| Role | Schoty | Huly |
|---|---|---|
| Page background | `#ffffff` | `#F1F1F4` |
| Panel / card | `#ffffff` | `#FFFFFF` |
| Nav background | `#f7f8f9` | `#FBFBFC` |
| Body text | `#172b4d` (navy) | `rgba(0,0,0,.8)` |
| Strong text | `#172b4d` | `#000` |
| Muted text | `#44546f` | `rgba(0,0,0,.5)` |
| Lines | `#dcdfe4` | `rgba(0,0,0,.06–.07)` |
| Primary button | `#0c66e4` | `#205DC2` |
| Link | accent | `#377AE6` |
| Hover / selected | `rgb(9 30 66/.06)` / tinted accent | `rgba(0,0,0,.04)` / `rgba(0,0,0,.08)` |
| Danger / warn | `#ae2e24` / `#a54800` | per-category colours |

### 11.2 Dark mode
| Role | Schoty | Huly |
|---|---|---|
| Background | `#1d2125` | `#161719` |
| Nav | `#1a1e21` | `#0E0F10` |
| Text | `#dee4ea` | `rgba(255,255,255,.8)` |
| Accent | `#579dff` | `#205dc2` toggle, `#377AE6` link |

- **Schoty dark +** Consistent and well tested (visual baselines).
- **Schoty dark −** Automation flow nodes stay white (hardcoded fallbacks).
- **Huly dark +** Deeper contrast and a more "pro tool" look.
- **Huly dark −** The Filter button text is very low contrast, and the sub-issue progress chip stays light grey.

### 11.3 Typography
| | Schoty | Huly |
|---|---|---|
| Family | System stack (SF / Segoe / Roboto) | **IBM Plex Sans** and **IBM Plex Mono** (webfonts) |
| Base | 14px / 1.43 | 14px |
| Headings | h1 1.5rem/500 | Page titles about 16–18px/600 in the toolbar |
| Small caps headings | .75rem uppercase, .04em | Small caps project names and section labels ("YOUR PROJECTS") |
| User control | ✗ | Font size setting ("Spacious") |

### 11.4 Shape, density, iconography
- **Corner radius.** Schoty 3px (controls) and 6px (large). Huly 4 / 6 / 8 / 16px, so it looks rounder and softer.
- **Control height.** Both 32px. Schoty uses 44px for touch pointers.
- **Density.** Huly packs more per row. Schoty rows are roomier but carry fewer fields.
- **Icons.** Schoty has none; everything is text, which hurts quick scanning. Huly has a full line-icon set for status, priority bars, components (◇), milestones (signpost), templates, labels and so on.
- **Colour use.** Schoty uses colour only for priority (red/orange) and the accent. Huly colours status categories (headers and icons), label dots and project icons, and the colours can be switched off.
- **Personalisation.**
  - Schoty: 8 accent colours per account, plus board backgrounds.
  - Huly: theme, font size, emoji style, language (flag picker), status ("Set your status"), and pinning which apps appear in the rail.

---

## 12. Only in Schoty
1. Workflow transitions with blocker acknowledgement and **approvals**
2. **Agents**: runs, approvals, budgets, stage graph, AI assist (summaries, subtasks)
3. **Timeline/Gantt** with dependencies and reschedule preview; **Calendar** in the tracker
4. **Dashboards** with widgets
5. Saved views with visibility scopes (personal / team / project / org) and board column mapping
6. Git links (PRs, commits, create branch), plugins, automations canvas, pipelines
7. Public boards, CSV import/export, Markdown export, Trash with restore
8. Multi-org switcher; enterprise admin (SSO, passkeys, 2FA, audit log, backups, budgets)
9. Optimistic-concurrency conflict handling in the UI
10. Strong accessibility (native dialogs, keyboard moves, announcements, 44px touch targets)

## 13. Only in Huly (the Tracker part)
1. **Components** and a **Labels** page; milestone pages with status tabs
2. **Estimation, spent and remaining time**, time reports, **state history**
3. **Sub-issues** created and navigated in place; parent breadcrumbs everywhere; sibling stepping
4. **Relations** (blocked by, related to), duplicate, move to project
5. **Attachments** and a rich comment composer (mentions, emoji, video); comment edit; activity timeline
6. **Context menu**, in-place editing everywhere, autosaved fields, issue drafts
7. **Filter builder** (17 fields), two-level grouping, manual ordering, column toggles
8. Single-key shortcuts and chorded navigation
9. In-app tabs, a collapsible nav, All issues / My issues tabs
10. Suite integration: chat, documents, drive, planner, office/video, HR, recruiting, test management

---

## 14. Problems seen

### Schoty
- **Overlap.** The hover "Move…" button covers the card title (MOB-6, light and dark).
- **Repeated label.** The "Issues" heading sits next to an "Issues" tab on the project page.
- **Squeezed table.** With the issue panel open, the list squeezes until titles wrap three times and ISO dates break across lines.
- **Grey statuses.** Every status lozenge is the same grey, so Done and Backlog look alike.
- **Hard-to-read timestamp.** "Updated" shows a full `12/6/2026, 11:29:38 AM`.
- **Native controls.** Native selects, date pickers and `confirm()` clash with the design, especially in dark mode.
- **Code-level issues.**
  - `.hint` has no CSS.
  - `packages/design-tokens/` is empty.
  - Automation and release-notes styles use undefined tokens with white fallbacks.
- **Seed data.** There are three boards named "asdf" in the local Northwind data (leftover test data, not a product bug).

### Huly
- **Unreliable loading.** Full page loads are slow. A direct link to the project URL rendered blank twice before working, and the console showed a JSON parse error on a page load.
- **Counts disagree.** List and board counts differ for the same column (173 vs. 166).
- **Noisy empty values.** "0h", "No component" and "Milestone" placeholders fill rows and cards even when unused.
- **Dark-mode contrast.** The Filter button text and progress chip are hard to read in dark mode.
- **Unlabelled icons.** Icon-only buttons everywhere, with no visible labels.
- **Lost context.** Opening an issue hides the list.

---

## 15. Suggested takeaways for Schoty, ranked by value for the effort
1. **Filter bar on boards and views** (status, assignee, label, priority, milestone, type, text), plus a saved-view filter editor. This is the biggest gap.
2. **Coloured status by category** on lozenges and board column headers (the spec already calls for this). It's cheap and helps scanning a lot.
3. **Richer cards and rows:** assignee avatar, labels, type icon, blocker flag (also in the spec).
4. **Right-click / "…" action menu** on cards and rows that reuses the existing dialogs (move, status, priority, assignee, labels, due, copy link, trash).
5. **A small icon set** for status, priority and type, replacing text glyphs, and filling the empty `packages/design-tokens`.
6. **In-place property editing** in the issue panel (pickers that save instantly), keeping the conflict handling, instead of one big Save form.
7. **Activity tab** (history plus comments) and comment edit/delete. The API already supports both.
8. **Attachments, relations and parent assignment** in the web UI. The API already supports these too.
9. **Global "New issue"** and a `C` shortcut, plus `G`-chord navigation, with shortcuts listed in ⌘K.
10. **Desktop sidebar collapse**, and per-project sub-links (Issues, Board, Milestones).
11. **Fix the overlap and wrapping bugs** in §14, and swap native `confirm()` and selects for app-styled popovers.

Worth *not* copying from Huly: an issue view that hides the list, empty placeholder chips, icon-only controls without labels, and very tall cards.

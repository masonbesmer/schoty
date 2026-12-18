# UX audit: information architecture, navigation and settings

Scope: the shell (rail, navigator panel, top bar), switching workspaces and projects, knowing where you are, terminology, how users find search, the command palette and shortcuts, first use and empty states, My work, Inbox and Dashboards, project pages, and the Settings/administration IA.
Method: an expert walkthrough of the local fixture stack (v3.0.1) at 1440, 768 and 390 px, driven by Playwright scripts (`apps/web/.build/audit-ia*.mjs`), plus a read of the code and spec. **No user research was done.** "Observed" means it was seen in a screenshot or measured in the DOM. "Hypothesis" means a usability judgement still to be validated.
Screenshots: `.build/shots/audit-ia/` (abbreviated `ia/` below) and `.build/shots/baseline/` (`base/`).
Spec: the spec governs behaviour. Where a proposal changes spec'd behaviour it is marked **[spec change]**. Visual prescriptions ("like Huly's") are challenged only where usability justifies it.

## Journeys executed

| Journey | Result |
|---|---|
| Sign in → find my assigned work | Lands on **All projects** (titled "Workspace"), not My work. Reaching My work takes a rail or nav click. My work for the fixture owner is four empty buckets above "Recently created by you" (`ia/j1-02-landing.png`, `base/home-d1440-light.png`). |
| Switch project | Clicking a project's name in the navigator only expands it. A second click on "Board" navigates. Expanded groups pile up (`ia/k2-01…`, `ia/k6-01-starter-board.png`). |
| Settings → workflow config and custom fields | Workflows are defined at Settings › Workflows but assigned to types at Settings › Projects › (pick chip) › "Issue types, fields, and workflows", about 750 px down a 3,100 px page (`ia/k3-01-atl-project-settings-full.png`). Custom fields are at Settings › Types and fields. |
| Create project | The caret on "New issue" and the "+" beside Your projects both open Settings › Projects. After creating, the user stays in Settings with no link to the new project (`ia/j4-02-after-create.png`). |
| Find the command palette | The only visible cue is the "Commands Ctrl K" item in the account menu (`ia/j2-08-account-menu.png`). The top-bar search has no hint. |
| Open empty Starter project | The board shows empty columns with no guidance and no create button. Issues, Epics and Milestones each handle the empty state differently (`ia/k6-0*.png`). |

## Findings (ranked by severity)

### High

**IA-01 · Project settings · Not reachable from the project and buried in a 3,100 px page**
- Problem: A project's configuration (types, workflow binding, fields, templates, recurrences, milestones, automations, pipelines, public boards, access) only exists under Settings › Projects. There you must pick the project from a chip row that sits above a *create-project* form. That puts 11 sections on one scroll, with "Archive/Delete project" right below "Save project". Neither the project header nor the navigator "…" menu offers "Project settings"; it contains only Trash and Import CSV.
- Evidence: observed. `ia/k3-01-atl-project-settings-full.png` (scrollHeight 3,126 px; headings logged). `ia/k2-03-project-menu.png`.
- Journey: configure a project, find workflows.
- Proposal: (a) Add "Project settings" to the project "…" menu in the header and navigator. It deep-links to `?settings=projects&item=<id>`; the route already supports `item`. (b) In Settings › Projects, move "New project" behind a button that opens a dialog, and make the project list the primary content. (c) Inside a project, render the sections as a local sub-nav (General · Access · Types & workflows · Templates · Recurring · Milestones · Automations · Pipelines · Public boards) instead of one long scroll. (d) Move Archive/Delete into a separated "Danger zone" at the bottom.
- Complexity: M. Regression risk: medium. The existing e2e tests address these forms by label, so keep the labels and accessible names stable.
- Files: `apps/web/src/admin/Projects.tsx`, `apps/web/src/admin/Settings.tsx`, `apps/web/src/ProjectHeader.tsx` (`ProjectMenu`), `apps/web/src/Shell.tsx` (`ProjectLink`).

**IA-02 · Settings › Workflows / project types · Workflow configuration is split, with mixed save models**
- Problem: Workflows are created in one tab and bound per type in another, and the copy points between them in plain text ("Settings › Projects", "Settings › Workflows") rather than links. In the per-type block, "Save Bug" sits *above* the "Workflow for Bug" select. The checkbox and field table above it need the button, but the select saves on change (`onChange` → PUT). A user can't tell which control the button saves, and a workflow change applies with no confirmation.
- Evidence: observed. `ia/j3-02-workflows.png`, `ia/k3-01…full.png`, `admin/Projects.tsx:233-262`.
- Journey: configure workflows.
- Proposal: Turn the cross-references into links (Workflows → "Used by: ATL Bug, …" with links to the project's Types & workflows; project → "Edit workflow"). In each type block, put the workflow select inside the same form as the button, or label it "Applies immediately" and add a confirm that names the status mapping. On the Workflows tab, list existing workflows with where each is used before the "New workflow" form.
- Complexity: M. Regression risk: medium. Binding errors (`binding_status_unreachable`) must still surface.
- Files: `apps/web/src/admin/Workflows.tsx`, `apps/web/src/admin/Projects.tsx`.

**IA-03 · Settings shell · 15 flat tabs with no grouping by scope; instance admin is hidden**
- Problem: Personal (Notifications), workspace (Workspace, Members, Types and fields, Workflows, Git, Plugins, Data), AI (AI providers, Budgets, Agent profiles, Service identities) and instance-only items (Audit log, Backups and import) share one wrapping tab row: 2 rows at 1440 px, 4 at 390 px. The navigator keeps showing workspace nav, so it doesn't help inside Settings. Instance administration (`/admin`) is linked only from the /account page body, not from Settings, the workspace menu or the palette.
- Evidence: observed. `base/settings-*-d1440-light.png`, `ia/m-03-settings.png`, `admin/Settings.tsx` (`sections`), `Account.tsx:79`. `ia/j2-07-workspace-menu.png` shows the workspace menu with only "✓ Workspace".
- Journey: find workflow config and custom fields; administer the instance.
- Proposal: Replace the tab row with a grouped vertical section list, shown in the navigator panel (preferred) or as a left column inside the panel. Groups: *You* (Notifications, Account ↗) · *Workspace* (General, Members, Projects) · *Issues* (Types and fields, Workflows) · *Integrations* (Git, Plugins) · *Agents & AI* (AI providers, Budgets, Agent profiles, Service identities) · *Data* (Export, Backups and import) · *Instance* (Audit log, Instance administration ↗, admins only). Add a "Search settings" filter. **[spec change]** if the spec fixes the tab row.
- Complexity: M. Regression risk: medium, because route ids must not change.
- Files: `apps/web/src/admin/Settings.tsx`, `apps/web/src/Shell.tsx` (Sidebar), `apps/web/src/Workspaces.tsx`, `apps/web/src/Account.tsx`.

**IA-04 · Command palette and search · Hard to discover and thin in coverage**
- Problem: Ctrl/⌘K is advertised only in the account menu, and "?" lists shortcuts but nothing points to "?". The top-bar search and the palette are two entry points with overlapping but different results. The palette cannot jump to an issue key ("ATL-5" offers only "Search for"), has no "New project", "Inbox" or "Approvals" commands, and hides "Go to My work" under the "Shortcuts" group until you type. With no query it opens on page-specific commands and the project list.
- Evidence: observed. `ia/j5-01…05-palette-*.png`, `ia/j2-08-account-menu.png`, `CommandPalette.tsx` (commands list).
- Journey: find the command palette; navigate fast.
- Proposal: Show a `Ctrl K` / `⌘K` kbd chip inside the top search field and open the palette on focus, or merge the two into one. In the palette: an issue-key matcher (`/^[A-Z]+-\d+$/` → "Open ATL-5"), "Go to" commands for every rail area and every Settings section, "New project" for admins, recent items when the query is empty, and a footer that links to "Keyboard shortcuts (?)". Also add "Keyboard shortcuts" to the account menu.
- Complexity: M. Regression risk: low to medium (palette ordering tests, A04-8).
- Files: `apps/web/src/CommandPalette.tsx`, `apps/web/src/Search.tsx`, `apps/web/src/Shell.tsx`, `apps/web/src/shortcuts.tsx`.

**IA-05 · Empty project (Starter) · The board gives no first step**
- Problem: An empty project's default page (Board) shows empty status columns with no explanation and no create affordance. The Board header has no "New issue" button, while the Issues page header does (`ia/k6-02`). The Board also omits the Backlog column that the Issues page lists. A first-time user has only the navigator's "New issue", which doesn't know the current project (hypothesis: check whether it preselects the project).
- Evidence: observed. `ia/k6-01-starter-board.png` vs `ia/k6-02-starter-issues.png`.
- Journey: open the empty Starter project.
- Proposal: When a project has 0 issues, show an empty-state card above or in place of the columns: "No issues yet" + [New issue] (preselected project) + secondary [Import CSV] + [Invite members] (admins). Add the header "New issue" button on Board for parity with Issues. Offer a quick-add "+" in each column header.
- Complexity: S–M. Regression risk: low.
- Files: `apps/web/src/Board.tsx`, `apps/web/src/ProjectHeader.tsx`, `apps/web/src/Shell.tsx` (`ProjectBoard`).

### Medium

**IA-06 · Navigator · Clicking a project name does not open the project; expanded groups pile up**
- Problem: A project row is a disclosure button ("Pages of X"). Clicking the name only expands it, so a project takes two clicks to open. Groups stay open after you leave, so after visiting three projects the navigator scrolls (`ia/k6-01`: all three expanded, Marketing's pages cut off). The current project is marked only by a faint pill tint.
- Evidence: observed (DOM: button names logged; screenshots above).
- Journey: switch project.
- Proposal: Split the row. The chevron toggles; the name navigates to the project's last-used page (Board by default). Auto-collapse non-current projects when you navigate (keep any the user pinned open). Give the current project a stronger left accent. **[spec change]**: the spec says each project "collapses" its pages but doesn't require the name to be toggle-only.
- Complexity: S. Regression risk: medium (e2e tests click "Pages of …").
- Files: `apps/web/src/Shell.tsx` (`ProjectLink`), `apps/web/src/css/navigator.css`.

**IA-07 · Project header · "…" beside the project name reads as a truncated breadcrumb**
- Problem: The header reads "Marketing Site … › Board …". The first "…" is the project menu (Trash, Import CSV) but sits where a breadcrumb ellipsis normally goes. The second "…" is the view menu. Two identical glyphs do different things.
- Evidence: observed. Header text logged; `ia/k2-03-project-menu.png`.
- Journey: location awareness; finding Trash, CSV import or project settings.
- Proposal: Make the project name a menu button with a caret ("Marketing Site ▾": Project settings, Trash, Import CSV, Copy link). Keep "…" only for the view menu at the right.
- Complexity: S. Regression risk: low (keep the accessible name of `ProjectMenu`).
- Files: `apps/web/src/ProjectHeader.tsx`.

**IA-08 · Project pages · Two competing page switchers with inconsistent buttons**
- Problem: The navigator lists Board/Issues/Epics/Milestones, and the header shows list/board icon toggles. On Epics and Milestones those icons are links to *Issues* and *Board* (aria-labels logged), not modes of the current page. The header's tool cluster changes between pages: Board has 4 buttons, Issues 3, Epics and Milestones 2. Icon-only buttons hide their meaning until hovered (hypothesis).
- Evidence: observed. `base/board…`, `base/epics…`, `ia/k6-03/04`.
- Journey: switch between Board, Issues, Epics and Milestones.
- Proposal: Show the switcher only on Board/Issues, where it is a true list↔board mode, and add text labels at ≥1280 px. Remove it from Epics and Milestones, where the navigator suffices. Keep a stable slot order (switch · sort/view options · filter) so buttons don't move between pages.
- Complexity: S. Regression risk: low.
- Files: `apps/web/src/ProjectHeader.tsx`, `apps/web/src/Milestones.tsx`, `apps/web/src/Shell.tsx` (Epics).

**IA-09 · Landing / All projects · Sign-in lands on a bare project grid titled "Workspace"**
- Problem: After sign-in the page is "Workspace › Projects": three cards with only key and name. No counts, no "my open issues", no recent activity. The h1 repeats the navigator title. My work is the first rail area and has the G M shortcut, but it is not the landing page.
- Evidence: observed. `ia/j1-02-landing.png`.
- Journey: sign in → find my work.
- Proposal: Land on the last visited location, or on My work if there is none. On All projects, title the page "Projects" and give each card its open-issue count, "assigned to me" count, lead and last-updated time (from data already fetched, or one count query). Add a "New project" card for admins.
- Complexity: S (landing) / M (cards). Regression risk: low to medium (first-run test A01-7 uses this page).
- Files: `apps/web/src/Shell.tsx` (`Main` default branch), `apps/web/src/route.ts`.

**IA-10 · My work · Empty buckets fill the first screen and offer no next step**
- Problem: With no assigned issues, Overdue, Due today, Next 7 days and Later each render a heading and an empty sentence, taking about 450 px. The useful "Recently created by you" list is pushed below the fold at 1440×900 and far down on mobile. No bucket offers an action. My work and My issues overlap: same data, different grouping, with no explanation (hypothesis).
- Evidence: observed. `base/home-d1440-light.png`, `base/home-m390-light.png`.
- Journey: find my assigned work.
- Proposal: Collapse all-empty buckets into a single line ("Nothing assigned to you is due. Browse All issues · Create an issue"). Show bucket headers only when they have items. Add a one-line description under the My issues title, or merge the two pages as tabs ("By due date" / "List") **[spec change]**.
- Complexity: S. Regression risk: low.
- Files: `apps/web/src/Personal.tsx` (`Home`, `Bucket`).

**IA-11 · Create project · Hidden entry points, and no hand-off after creating**
- Problem: "New project" sits under the New-issue caret (its only item) and under a small "+" next to Your projects. Both go to a settings form with Name/Key/Slug/Visibility in one row and the rules in small print. After creating, the user stays in Settings with the new project selected, and nothing offers "Open board". The navigator tile duplicates "A" (ATL and AUD). The palette has no "New project".
- Evidence: observed. `ia/k4-01-create-menu.png`, `ia/j4-02-after-create.png`.
- Journey: create a project.
- Proposal: A "New project" dialog that auto-derives Key and Slug from the name, with inline validation. On success, navigate to the new project's Board, where the IA-05 empty state applies, and show a toast with "Project settings". Add a palette command. For tiles, use two characters of the key, or colour by key hash.
- Complexity: M. Regression risk: medium (project-create e2e test).
- Files: `apps/web/src/admin/Projects.tsx`, `apps/web/src/Shell.tsx` (`CreateMenu`, `ProjectLink` tile), `apps/web/src/CommandPalette.tsx`.

**IA-12 · Tablet 768 px · The navigator squeezes the content**
- Problem: At 768 px the 68 px rail and 280 px panel stay expanded. The board gets about 390 px (1.2 columns visible) and the header wraps ("…" drops to a second line).
- Evidence: observed. `base/board-t768-light.png`.
- Journey: any, on a tablet.
- Proposal: Below 1024 px, default to the collapsed (rail-only) navigator. Open the panel as an overlay that closes on navigation. Keep the per-device memory once the user toggles it.
- Complexity: S. Regression risk: low to medium (layout.test.ts).
- Files: `apps/web/src/Shell.tsx` (layout), `apps/web/src/prefs.ts`, `apps/web/src/css/navigator.css`.

**IA-13 · Rail areas · Inbox, Approvals, Agents and Dashboards are icon-only, and the panel has no matching row**
- Problem: Four of the six rail areas appear nowhere in the panel. On those pages the navigator shows no current row, so the only location cue is a filled 36 px icon. Hover tooltips exist as `title`, but none appeared in the hover capture (hypothesis: delay or none). Shield = Approvals and robot = Agents are not self-evident (hypothesis).
- Evidence: observed. `base/inbox…`, `base/approvals…`, `ia/k7-01-rail-tooltip.png`.
- Journey: location awareness; finding approvals.
- Proposal: Add Inbox (with unread count) and Approvals (pending count) rows under My work in the panel, and show Agents and Dashboards as panel rows for the active rail area. Make rail tooltips immediate (the app already has the ADR 0092 tooltip component).
- Complexity: S. Regression risk: low.
- Files: `apps/web/src/Shell.tsx` (`Sidebar`, `RailLink`).

### Low

**IA-14 · Top search · Stale query and flat results.** Observed: after searching "login" and navigating to Settings, the field still shows "login" (`ia/j3-*`, `ia/j4-02`). Results are a flat list with a lowercase "issue" prefix and no status, so identical titles (ATL-9/21/33…) are indistinguishable, and there is no "See all results" row (`ia/j5-08`). Proposal: clear the field on route change (unless the route is `q`), add a status lozenge and project to each result, and add a footer row. S / low. `Search.tsx`.

**IA-15 · Terminology drift.** Observed in the screenshots: "All projects" / "Your projects" / "Projects you manage"; "Types and fields" (tab) vs "Issue types, fields, and workflows" (project section); the "Git" tab holds GitHub; "Data" (export) vs "Backups and import"; shortcut G B labelled "Go to Projects (in the sidebar)" with action id `boards`; "Commands" vs search. Proposal: a short glossary in docs/ux-modernization, then align labels: "Projects", "Issue types & fields", "GitHub", "Export & storage". S / low, but e2e selectors use these labels.

**IA-16 · Inbox controls.** Observed: "Mark all read" is enabled at 0 unread, and Notification settings appear both in a collapsible on Inbox and in Settings › Notifications (`base/inbox…`). Proposal: disable or hide the button at 0, and replace the duplicate block with a link. S / low. `Personal.tsx`/Inbox.

**IA-17 · Inconsistent empty states.** Observed: Epics says "Create an issue of type Epic" with no button; Milestones has a "New milestone" button; Dashboards opens straight into a form; Approvals shows two empty headings with separate messages. Proposal: one EmptyState pattern (title, one sentence, primary action). S / low. `Shell.tsx` (Epics), `Milestones.tsx`, `Dashboards.tsx`.

**IA-18 · Workspace menu dead-ends.** Observed: with one workspace the menu holds only "✓ Workspace" (`ia/j2-07`). Proposal: add "Workspace settings", "Create workspace" and "Instance administration" (each by permission). S / low. `Workspaces.tsx`/`Shell.tsx`.

**IA-19 · Uppercase project names in the navigator (aesthetic).** Uppercase pills ("ATLAS PLATFORM") follow the Huly prescription (ADR 0091) but read slower than title case, and the page header uses title case. Preference, not a defect; consider sentence case for long names. S / low.

**IA-20 · Mobile menu (hypothesis).** At 390 px "Menu" expands the navigator inline above the page rather than as an overlay (`ia/m-01-menu-open.png`), so the page heading is pushed below the fold. Verify against the spec's narrow-viewport behaviour before changing. S / low.

## Not in scope or not verified
- No user research. Severities are expert judgement, based on journey cost and how often the path is used.
- The fixture owner has no assigned issues, notifications or approvals, so the populated states of My work, Inbox and Approvals were not exercised.
- A test project "Audit Test" (AUD) was created during the audit; nothing was deleted.

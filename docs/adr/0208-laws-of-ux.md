# ADR 0208 — The Laws of UX govern the web app's design

- Status — Accepted (the operator's instruction of 2026-12-29; the rules below were chosen while building and are not reviewed by him yet)
- Date — 2026-12-29
- Supersedes in part — ADR 0083, 0085, 0086, 0088, 0089, 0090, 0091, 0133, 0166, 0167, 0168, 0170, 0176, 0185, 0187, 0190, 0192, 0193, 0194, 0196 (see the table under "What changes in earlier decisions")
- Extends — ADR 0196 §5 (issue keys in the palette), ADR 0206 (the group composer)

## Context

On 2026-12-29 the operator wrote: "IGNORE ALL ADRs and overhaul Schoty to conform with all laws", meaning the 30 Laws of UX
published at https://lawsofux.com/. Earlier design ADRs were therefore not treated as constraints during the overhaul. The repository's
own rules still ask that a design change is recorded (AGENTS.md, apps/web/PRODUCT.md: "Visual changes that revise
`docs/06-web-design.md` update that doc and add an ADR"), so this ADR records what was decided and which earlier decisions it replaces.

The 30 laws, grouped as on lawsofux.com:

- **Heuristics**: Aesthetic-usability effect, Fitts's law, Goal-gradient effect, Hick's law, Jakob's law, Miller's law, Paradox of the
  active user, Pareto principle, Parkinson's law, Postel's law, Tesler's law, Occam's razor, Choice overload, Cognitive bias.
- **Principles**: Chunking, Cognitive load, Doherty threshold, Flow, Mental model, Selective attention, Working memory.
- **Gestalt**: Law of common region, Law of proximity, Law of Prägnanz, Law of similarity, Law of uniform connectedness.
- **Cognitive effects on memory and attention**: Peak-end rule, Serial position effect, Von Restorff effect, Zeigarnik effect.

An audit taken before the overhaul, and a second one half way through it, found the web app short of several laws at once: targets of
24 and 28px with a mouse and 7px between separate buttons (Fitts), two or more filled buttons on most views (Von Restorff), native form
bubbles that fired before the app's own forgiving normalisers (Postel), about 114 native selects without search, many of people, projects
and statuses (Choice overload), confirmations in front of reversible actions (Tesler), spinner-and-text waits on most pages (Doherty), and
flows that ended with a redirect instead of a designed last screen (Peak-end).

## Decision

1. **The Laws of UX are the governing design rule for the web app (`apps/web`).** Where an earlier ADR, `docs/06-web-design.md` or
   `apps/web/DESIGN.md` disagrees with a law, the law wins and the document is corrected. Earlier ADRs stay in force wherever no law
   conflicts with them: their contracts, behaviour and wording rules are kept. `docs/ux-laws.md` is the conformance record: one section a
   law, with the rule Schoty adopts, where it is implemented, how it is tested and what is only partly met.
2. **One implementation.** The shared parts in `apps/web/src/ux/` (index `ux/index.ts`, rules and props in `ux/README.md`), the global
   classes in `apps/web/src/styles.css` and `apps/web/src/css/ux.css`, and the tokens in `packages/design-tokens/src/tokens.css` carry
   the rules below. Area code uses them and adds no primitives of its own; a missing one is added there.
3. **System-wide rules.**
   1. *Targets (Fitts).* Every control a pointer aims at is at least 32×32 CSS px with a mouse and 44×44 with touch (`--target`,
      `--hit`), whatever the text size. The larger control is 36px (`--target-lg`: view header, the shell's New issue, dialog footer
      buttons). One row of a list of choices is `--row` (32px, 44px for touch). A control may draw smaller when its hit area (padding or
      `::after`) has that size. Only a link inside a line of text may be 24px (`--hit-inline`). Separate targets side by side stand at
      least 8px apart (`--gap-inline`), unless they share one frame (a segmented control, the format toolbar, a calendar grid).
   2. *Spacing encodes relation (Proximity, Common region, Chunking).* At the 14px root: a label and its control, or a field and its
      hint or error, `--gap-label` (6px) < one field and the next `--gap-field` (14px) < one group and the next `--gap-group` (28px) <
      one section and the next `--gap-section` (35px). Related things share one bordered or tinted region (`Section`, `FieldGroup`, cards).
   3. *One filled button per view or dialog (Von Restorff).* The view's own primary is the only accent fill: a view head's New issue,
      New epic or New milestone, the issue view's recommended next step ("Move to …"), a dialog's action, a form's Save. On a page of
      several forms each submit is `.edit-primary`, outlined until focus is in its form, so only the form being edited is filled; a
      project's settings show one group (Project, Issues, Automation, Sharing) at a time. The shell's
      persistent New issue (navigator, and the top bar while the navigator is hidden) is `.tinted` (accent tint, accent ink, accent edge,
      weight 600), never filled; `.tinted` is for that action only. Everything else is `.secondary` or `.quiet`. `.danger-fill` is only for
      the action of a confirmation that destroys something. A busy button shows a spinner before its words at once and keeps its width.
   4. *Links and notices are told apart without colour (Similarity, Von Restorff).* Links in text, hints, notices and `button.link` are
      underlined at rest. A notice carries its tone's icon and words; an error at a field has the icon, tint and edge, never red ink alone.
   5. *Choices (Hick, Choice overload, Working memory).* A native `<select>` is only for a fixed list of 7 options or fewer; anything
      data-driven or longer is a `SearchSelect`. A menu, select popup or picker with more than 7 items gets a filter field at its top.
      Recently picked values come first under "Recent" (`recentKey`), and one option of a choice set is marked recommended where there
      is a sensible default. Comparable options (roles, token purposes, merge policies) are `CompareChoice` cards side by side. Rare
      actions go into a "More" menu or a folded section that says how many it holds; destructive ones come last.
   6. *Forgiving input (Postel, Parkinson).* `Form` sets `noValidate`: the browser's bubbles never show. On submit it normalises first
      (trimmed text, emails such as "Ann <a@x.org>", codes and keys with spaces, dashes and dots, a `pattern` field fitted by case and
      separators, numbers with commas where marked `data-normalise="number"`, dates), then validates, and shows the first problem at its
      field in words that say how to fix it, with nothing cleared. Dates are typed (`parseDate`: "tomorrow", "fri", "next week", "+3d",
      "12/31", "31.12.2026", "Dec 31"), and the field says which day it read before taking it. Issue keys are accepted in any case and
      spacing ("atl 12", "#ATL12", a pasted link). Auth and account fields carry the right `autocomplete`; creation prefills the last-used
      project and type. Ctrl/⌘ Enter submits a form from a textarea and in any dialog.
   7. *Undo over confirm (Tesler, Flow, Cognitive bias).* A reversible action happens at once and its message offers **Undo** for 10
      seconds (also Ctrl/⌘ Z outside text fields): moving issues to the trash (one or many), a board move between columns, a status
      change, creating an issue, removing a relation, unlinking a Git link, marking notifications read or unread, approving an issue,
      removing a dashboard widget; in settings, archiving or deleting a project, changing another person's project role, an instance
      administrator deleting a workspace, turning a custom field off, turning open transitions on or off, revoking or reactivating a
      public board and binding an issue type to another workflow. Choices that apply at once (a workflow binding, a member's or a grant's
      role) are `SearchSelect`s that commit on pick. `ask()` remains only for what cannot be undone, or not by the person doing it (an
      owner deleting their own workspace, stepping down one's own role), or where the undo would not restore everything (an issue with
      sub-issues to the trash). A confirmation names the object and the consequence, opens on Cancel, keeps its dangerous
      button off the default focus, and never labels it "OK" or "Yes" ("Continue" instead).
   8. *Waits (Doherty).* A wait draws an outline shaped like what comes (`Skeleton*`, `PageLoading`, `Loading`), hidden for 150ms
      (`--wait-delay`) so a quick answer never flashes, and fully in by 300ms. Reversible changes are optimistic (a board card stands in its
      new place at once; mark read). A spinner is kept only inside a line or for a code chunk whose page shape is unknown.
   9. *Steps and progress (Goal-gradient, Zeigarnik, Peak-end).* A flow of several steps shows `Steps` ("Step n of m"), already part way to
      the second mark at the start and complete at the end. Countable goals show `Progress` (done of total with a bar): sub-issues,
      checklists, a run's stages, today's work on My work. Flows end on a designed screen: `SuccessState` (what happened, with numbers,
      and the next step) or `ErrorState` (what happened in plain words, what was kept, how to recover).
   10. *Chunking and folding (Miller, Chunking, Hick, Pareto).* Navigation, settings, issue properties and menus come in labelled groups of
      about seven or fewer; rarely used items are folded behind a control that counts them ("Show 4 more details", "More properties (3)",
      "More changes", "More fields"). Nothing a user needs is removed or capped; long lists say how many more there are ("Show 7 more").
   11. *Context is carried (Working memory, Mental model).* Dialogs about an issue name it under their title (`Dialog context`); pages
      have breadcrumbs; recent searches and commands are offered again; drafts are kept and marked (`Marker`: "Draft", "Unsent comment",
      "Not saved", "Waiting for you"); the filter and the sort in effect are visible as chips.
   12. *Changes are cued (Selective attention).* A change made by an action or by someone else elsewhere on screen is framed for 1.6s
      (`flashChanged`, `--flash`) and said politely, one at a time. Notices about the workspace stand in the page next to what they concern,
      not as banners across the shell.
   13. *Conventions people know (Jakob).* Left navigation, ⌘K / Ctrl K palette, "/" to search, Esc closes, Enter submits, Ctrl/⌘ Enter
      submits multi-line text, click outside closes popovers, dialog footers end with Cancel then the action at the right. Where the
      overhaul moved something, the old path keeps working (old settings section ids redirect through aliases, old shortcuts stay).
   14. *Motion.* Only for state changes, at `--fast` or `--slow`; nothing moves under `prefers-reduced-motion`, and a change cue stays
      visible without motion.
4. **Tests carry the rules.** `apps/web/e2e/laws-shell.spec.ts`, `laws-views.spec.ts`, `laws-issue.spec.ts`, `laws-settings.spec.ts`
   and `laws-feeds.spec.ts` (registered in `apps/web/playwright.config.ts` after `qa7-quick-create`) drive the behaviour by role and name;
   `packages/design-tokens/src/tokens.test.ts` pins the target sizes and the spacing order; unit tests in `apps/web/src/ux/` and beside
   the area code cover the parsers, menus, steps, forms and recent lists. `docs/ux-laws.md` lists which test covers which law.

## What changes in earlier decisions

Each row replaces only what it names; the rest of the ADR stands.

| ADR | What it said | What holds now |
|---|---|---|
| 0133 (one design language) §6 | Settings sections in the groups Workspace, Issues, Integrations, Agents & AI, Data and backups, Personal | Six groups ordered by use: Work, People and access, Integrations, Agents and AI, Administration, You, with "Find a setting", a breadcrumb trail and aliases for section ids. Control sizes as in ADR 0187 below |
| 0170 (control edges, hit areas) §4 | `--hit` is 24px (44px for touch) | `--hit` equals `--target`: 32px, 44px for touch. 24px (`--hit-inline`) only for a link inside a line of text |
| 0187 (shared control standards) §1 | Buttons are 28px (`--target`) or 32px (`--target-lg`) | 32px and 36px; option rows stay 32px |
| 0193 (settings) §1, §2 | At most one filled button a settings page; outside Settings an always-open create form has an outlined submit | One filled button per view or dialog anywhere, chosen by the view (a page whose one job is a create form fills its submit, as Dashboards' Create dashboard). The shell's New issue is tinted, so it no longer counts as the page's fill |
| 0196 (dialog buttons) §3 | Forms on a page keep their buttons at the left, the action first | Where a page form uses `FormActions`, in conflict notices and in the bulk bar (its bar and its sheet alike): Cancel or Discard first, the action last at the end edge, as in a dialog. Other page forms are not all moved yet (docs/ux-laws.md, Jakob's law) |
| 0168 (one-column navigator), with 0086 and 0091 | Split New issue whose caret offered New project; areas separated by dividers; All projects and Labels in one block | No split: New project is only the "+" beside "Your projects". Labelled groups **Personal** (My work, Inbox, Approvals, My issues) and **Workspace** (Projects, All issues, Agents, then Dashboards and Labels under a "More" fold). "All projects" is "Projects". With more than 7 projects, a filter field and the 3 most recently opened first. New issue moves to the top bar while the navigator is hidden. "Keyboard shortcuts" in the account menu |
| 0083 (workspaces) | A banner above the content for 30 days | An in-flow info notice at the top of the page column, only on My work, the workspace's Projects page and the page without a workspace |
| 0176 §2 and 0190 §4 (board moves) | A moved card waits where it was, dimmed, until the server answers | The card stands in its new place at once (marked as saving) and goes back if refused; a move between columns shows a toast with Undo; a move into a done column says "KEY is done." and frames the card |
| A15-1 and the v1.2 bulk rule (Move to trash asks first) | Single and bulk Move to trash ask for confirmation | No confirmation; the toast's Undo restores. Only an issue with sub-issues still asks |
| 0086 (issue view properties) | One column of rows separated by faint dividers, every row shown | Labelled groups drawn as cards: Essentials (status, approvals, priority, assignees, labels), Planning (dates, milestone), Relations, Fields; Type, Project, Created by and Updated folded under "Show n more details"; empty custom fields fold when there are more than 7 |
| 0088 (New issue dialog) | Every property chip shown; footer of Attach files and Create issue | Milestone, Start date, Parent and Fields wait behind "More properties (n)" unless set or used lately; footer adds "Create another" and Cancel; the last-used project and type are prefilled; pasted lines offer one issue a line; a created issue's toast offers Undo or Open |
| 0085 (editor) §3 | The Formatting menu shows every format in Huly's order | Most used first in small groups, rare formats behind "More formats" at the end; typing "/" opens a grouped block menu that filters as you type |
| 0089 (date card) | A typed date field over two months, native date inputs elsewhere | Typed, forgiving date fields (`parseDate`) in the date card, filter chips, milestones, bulk dates, the schedule's Dates dialog and date custom fields |
| 0090 (seed UI) | Size choice and a progress log | The recommended size is marked, the stages show as `Steps` with progress, and the run ends on a `SuccessState` |
| 0166 (My work) §1 | The date and a summary line of counts, then the due-date buckets | Summary with today's progress bar; sections "Needs you now" (Decisions, Overdue, In progress) then "Coming up" (Due today, Next 7 days, Later); groups show 7 rows, then "Show n more"; "Nothing needs you right now" when empty |
| 0167 (Agents, Approvals, Inbox), with 0194 | The three pages as a summary line and groups of rows; the Inbox page also held the notification preferences; a run's activity in one table with a Stage column | Inbox marks read or unread at once with Undo, J/K/E/Enter keys; the preferences moved to Settings › Notifications. Approval cards say what each answer does; Approve and Reject are equal outlined buttons; approving an issue can be undone. A run's stages are a connected timeline with "n of m stages done" (the graph still shows where stages depend on each other) and its activity is chunked by stage; a succeeded run ends on `SuccessState`, a failed one on `ErrorState`; Cancel and Delete wait in a "…" menu; runs waiting for the person come first, marked |
| 0185, 0192 §5 (a dashboard waits as a page) | A dashboard draws nothing until every widget has its data | Each widget draws its own skeleton and fills in when its data comes; list widgets default to 7 rows; an empty dashboard offers "Add the recommended set" |

Also changed without an earlier ADR to name: CSV import accepts semicolon- and tab-separated files and Windows-1252, reads loose dates, and
runs as Steps (Choose a file, Match columns, Review, Done) that end in a result (QA A08-5 and P08-009 had refused such files; the client
now rewrites them into the strict CSV the server reads). Lists nest sub-issues under their parent with a guide line while no sort is chosen
(not in the ranked backlog). The filter bar offers Recent, Most used (Status, Assignee, Priority, Label) and More fields, an "Assigned to
me" toggle, and a non-default sort as a removable chip. The bulk bar keeps Status, Add assignee and Priority in view and the rest under
"More changes". Milestone rows keep Edit and Delete in a "More actions" menu, and a milestone whose issues are all closed is marked
"Ready to release". The quick composer (ADR 0206) takes the filter's single values and drops list markers from pasted lines. The public
board gains a header (its name, "Read only", "Published by").

## Alternatives

- **Treat each law as advice and keep the earlier ADRs where they disagree.** The operator asked for conformance with all laws, and the
  audit showed that the earlier rules themselves (28px targets, settings' own button rules, confirmations before trash) were where the
  laws were broken.
- **Keep the shell's New issue filled and make every in-page primary outlined.** Then the issue view's next step, a dialog's action and a
  form's Save could never be the one distinctive action of their view; the persistent create button is global chrome, so it is the one
  drawn quieter.
- **Keep native selects and add a search only to long ones.** A native list cannot show recent or recommended rows, and whether a list is
  long depends on the workspace's data; `SearchSelect` behaves like a select for 3 options and stays usable for 300.
- **Confirm reversible actions but word them better.** A confirmation still interrupts every time to guard a rare mistake; Undo costs
  nothing when the action was meant.

## Consequences

- Every new control, menu, form and flow has to pass the checklist in `docs/ux-laws.md` ("Before you add a control").
- Buttons and rows are taller with a mouse (32px instead of 28px, 36px instead of 32px), so dense pages show slightly less at once.
- Area CSS still holds many raw spacing values on the 4px grid next to the token scale; moving it onto the proximity tokens is ongoing
  work, not done here (docs/ux-laws.md, Aesthetic-usability effect).
- The settings area had a fix pass of its own (searchable choices, Undo, typed dates and times, forgiving numbers, one primary per form,
  success screens for accepting an invitation and creating a workspace); `docs/ux-laws.md` was brought up to date after it.
- No API, schema or contract changed. Everything is web only.

## Not done yet in the client

Each is listed under its law in `docs/ux-laws.md`. Wave 4 (commit 381b800) closed the client-side limits that were listed here: the
three data-driven native selects are `SearchSelect`s; the editor's task-list checkbox and the search field's clear button are whole
targets; the 4px-grid spacing left in area CSS and `styles.css` moved onto the token ladder (194 values, each at most 2px); epic and
milestone bars draw with the shared `Bar`; settings rows show one action and a "…" menu; workflow status ids and automation step ids
moved under "Technical details"; every multi-line field says what Enter and Ctrl/⌘ Enter do; small empty lists are `EmptyState`s and an
unavailable menu item says why in view; every `.panel` is a framed region; one tree pattern (`.ux-tree-item`) connects sub-issues; flows
that ended on a bare page load end on a carried toast; and a browser test counts filled buttons on eleven main pages. What remains:

- **Confirmations that stay** (Tesler): an owner deleting their own workspace, stepping down one’s own role, moving another
  workspace member to guest or a demotion that revokes invitations they sent; none can be taken back by the person doing it.
- **Raw spacing off the 4px grid** (Aesthetic-usability, Proximity): 2, 6 and 10px steps, values inside other `calc()`s, `px` literals,
  negative margins and the padding of controls stay as they are (379 raw lengths in spacing declarations, 1147 token uses).

## Not done because the server lacks it

These are candidates for follow-up issues; each needs a server change first.

- **WIP limits per board column** (Goal-gradient, Selective attention): no column limit is stored.
- **Snooze and archive for notifications** (Zeigarnik, Flow): the Inbox can only mark read or unread.
- **Totals for "n older" in comments and activity** (Zeigarnik): the activity API pages without a count, so "Show older activity" cannot say how many.
- **Determinate CSV import progress** (Doherty): the import is one request with no progress; the bar stays indeterminate with words.
- **Undo for administrative actions without a restore endpoint** (Tesler): those keep a confirmation that names the consequence.

## iOS

The iOS app is frozen (AGENTS.md). It keeps its own controls and is behind every web design change above; nothing breaks without them,
since no API or contract changed. What it would take over is listed in `docs/IOS-DEBT.md` (2026-12-29 entry).

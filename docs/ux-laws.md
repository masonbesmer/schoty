# Laws of UX: conformance record

The web app (`apps/web`) follows the 30 Laws of UX of https://lawsofux.com/ (ADR 0208, the operator's instruction of 2026-12-29). This
file is what a reviewer checks against: for each law, the rule Schoty adopts, where it is implemented, how it is tested, and what is only
partly met. It was written on 2026-12-29 against branch `claude/tender-cannon-71mtf5` and brought up to date at commit e252242, after the
settings fix pass, two rounds of browser-test fixes and a final polish; the known limits below are the ones found in the code at that commit.

Paths are relative to `apps/web/src/` unless they start with `apps/`, `packages/` or `docs/`. "Primitives" are the shared parts in `ux/`
(props and rules in `ux/README.md`, one import from `ux/index.ts`). Tokens are in `packages/design-tokens/src/tokens.css`. Browser specs
are `apps/web/e2e/laws-shell.spec.ts`, `laws-views.spec.ts`, `laws-issue.spec.ts`, `laws-settings.spec.ts` and `laws-feeds.spec.ts`
(written "laws-shell" and so on below); per the repository's rules only the orchestrator runs them.

## Sizes and spacing at a glance

| Token | Value (14px root) | Use |
|---|---|---|
| `--target` / `--hit` | 32px, 44px with a coarse pointer | least size, or least hit area, of anything a pointer aims at |
| `--target-lg` | 36px (44px touch) | view header controls, the shell's New issue, dialog footer buttons |
| `--row` | 32px (44px touch) | one row of a menu, picker, select popup or palette |
| `--hit-inline` | 24px | a link inside a line of text only |
| `--gap-inline` | 8px | least room between separate targets side by side |
| `--gap-label` < `--gap-field` < `--gap-group` < `--gap-section` | 6 < 14 < 28 < 35px | label to control (and field to hint) < field to field < group to group < section to section |
| `--wait-delay`, `--fast`, `--flash` | 150ms, 120ms, 1.6s | before a loader shows; state-change motion; how long a change cue stays |

`packages/design-tokens/src/tokens.test.ts` pins the target sizes ("a target is at least 32px with a mouse and 44px for touch"), the 36px
larger control and 32px row, and the order of the spacing ladder.

## Heuristics

### 1. Aesthetic-usability effect
People see an attractive design as more usable and forgive small problems in it, which can also hide real ones.
- **Rule.** One look from tokens only: colour, radius, shadow, type size and motion come from `tokens.css`; empty, loading, error and
  success states are designed parts, never bare text; polish never stands in for a working flow (each law below is checked on behaviour).
- **Where.** `tokens.css`; `styles.css` and `css/ux.css` (the global system); `EmptyState.tsx`, `ux/Skeleton.tsx`, `ux/Result.tsx`
  (`SuccessState`, `ErrorState`), `ux/Notice.tsx`; `loading.tsx` (`PageLoading` and `Loading` draw an outline by default).
- **Tested.** `tokens.test.ts` (contrast of every text token on every surface and notice tint, both themes, every accent); the existing
  visual specs (`visual`, `qa5-visual`) for board, issue view and sign-in.
- **Known limits.** Area CSS still mixes two spacing rhythms. In `css/*.css` outside `settings.css` and `ux.css`, every margin, padding
  and gap value that equals a `--space-*` step exactly (in rem, or `calc(n * var(--px))` with n = 3.5, 7, 10.5, 14, 17.5, 21, 28, 35 or
  42) was swapped for the token without changing any computed value (206 values): of 919 such declarations, 417 still hold a raw length
  (571 before) and 275 use a token (98 before). What is left is mostly on a 4px grid (`calc(4 * var(--px))`, `calc(8 * var(--px))`,
  `calc(12 * var(--px))`, `calc(16 * var(--px))`), between the token steps of 3.5px, so moving it changes the look; px values and
  negative margins were left alone. `styles.css` was not part of that pass. The epic bar (`ProjectViews.tsx`, `.epic-bar`) and the
  milestone bar (`Milestones.tsx`, `.milestone-track`, which shows canceled issues and a marker at today) keep drawings of their own
  beside `Progress`.

### 2. Fitts's law
The time to reach a target depends on its distance and size.
- **Rule.** Every target is at least `--target` (32px with a mouse, 44px for touch); a smaller drawing gets a hit area of that size
  (padding or `::after`). Only a link inside text may be 24px. Separate targets stand `--gap-inline` (8px) apart unless they share one
  frame. The primary action sits where attention already is: at the end of the view header, at the end of a dialog footer, next to the
  last field; row actions sit on the row; destructive actions are set apart (last, after a separator).
- **Where.** Tokens `--target`, `--target-lg`, `--row`, `--hit`, `--hit-inline`, `--gap-inline`; `styles.css` (every button class has
  `min-inline-size: var(--target)`), `css/ux.css`; examples: `css/navigator.css` (`.nav-group-head` and `.nav-project-row` gaps),
  `css/issue-view.css` (sibling arrows, relation remove and attachment delete at `--target`; the next step at `--target-lg`),
  `css/new-issue.css` (close and attach at `--target`, the staged file's remove with an `::after` hit box), `css/lists.css`
  (`.milestone-actions`), `css/activity.css` (`.composer-end`, `.entry-tools`); board cards (`css/board.css`): the property buttons keep
  their 24px drawing (ADR 0133 §3), but with a mouse (`@media (pointer: fine)`) each has a 32px hit box and the boxes stand `--gap-inline`
  apart side by side and row to row (44px boxes under a coarse pointer); the assignee avatar is a whole target at every pointer; the
  dashboard tile's resize corner has a whole-target hit area; on a phone a column's add row is a full-width button with its words.
- **Tested.** `tokens.test.ts`; laws-shell "the navigator … has whole targets" (each row at least 32×32, at least 7.5px between the
  "Your projects" toggle and its "+"); laws-views "a column's + adds a card" (the "+" at least 32px tall).
- **Known limits.** The editor's task-list checkbox is 24×24 with a mouse (`css/editor.css`; a whole target under a coarse pointer).
  The search field's own clear button (`::-webkit-search-cancel-button`, `css/search.css`) is drawn 24px and cannot take a hit area of
  its own.

### 3. Goal-gradient effect
Motivation grows as the goal gets closer; showing progress, even a head start, helps people finish.
- **Rule.** A flow of several steps shows `Steps` ("Step n of m"): the line starts half way to the second mark and reaches the last mark
  at the end, where every step shows done. Anything with a countable goal shows `Progress` (a bar and "3 of 8 done", "All 8 done").
- **Where.** `ux/Progress.tsx` (`Steps`, `Progress`, `ProgressBar`). Steps: first-run setup and password reset (`Auth.tsx`), the first
  workspace's "Getting started" (`Shell.tsx`), authenticator and passkey enrolment (`Account.tsx`), CSV import (`CsvImport.tsx`), demo
  data (`Seed.tsx`), workspace import (`admin/Export.tsx`), Git setup (`admin/GitHub.tsx`), plugin install (`admin/Plugins.tsx`), workflow
  publishing (`admin/Workflows.tsx`), accepting an invitation (`Auth.tsx`: Invitation, Your account when there is none, Done). Progress: sub-issues (`SubIssues.tsx`, and a progress row on board cards in `Board.tsx`),
  checklists (`Checklist` in `forms.tsx`, same `.ux-bar`), a run's stages (`AgentDashboard.tsx`), today's work on My work (`Personal.tsx`).
- **Tested.** `ux/global.test.tsx` "Steps reach the last mark"; laws-shell "an empty workspace shows the way to a first issue, the step
  done counted"; laws-issue "a parent shows how far its sub-issues are"; laws-feeds "a run at work shows its stages done of all";
  laws-views "a semicolon file … imports in steps".
- **Known limits.** The CSV and workspace imports show an indeterminate bar with words, since the server reports no progress (ADR 0208,
  "Not done because the server lacks it"). Board columns have no WIP limit to count towards (server).

### 4. Hick's law
The time to decide grows with the number and complexity of choices.
- **Rule.** No long flat lists: group, order by use, put rare items behind "More" (with a count where it folds content); mark one
  recommended option in a choice set; long forms become steps or folded sections.
- **Where.** Navigator "More" fold for Dashboards and Labels (`NavMore` in `Shell.tsx`); `MoreMenu` (`ux/Menu.tsx`; e.g. a run's Cancel
  and Delete in `AgentRuns.tsx`, a milestone row's Edit and Delete in `Milestones.tsx`, a person's rare account actions in `admin/Users.tsx`,
  and rows in `admin/Recurrences.tsx` and `admin/Automations.tsx`); a project's settings one group at a time, Project (General, Access,
  Danger zone), Issues, Automation, Sharing (`Sections` in `admin/Projects.tsx`); New issue's "More properties (n)"
  (`CreateIssue.tsx`); the editor's "More formats" and its "/" block menu in groups Text, Lists, Insert (`Editor.tsx`); the bulk bar's
  "More changes" (`IssueList.tsx`); the filter menu's Recent, Most used and More fields (`FilterBar.tsx`); the issue view's "Show n more
  details" (`IssueProperties.tsx`). Recommended: the next status (`recommendedStep` in `Transitions.tsx`, also the one filled choice of
  the board's transition dialog in `Board.tsx`), the agent and pipeline last run (`AgentRuns.tsx`), the seed size (`Seed.tsx`), the
  recommended dashboard set (`Dashboards.tsx`), the everyday role (`admin/Access.tsx`).
- **Tested.** `ux/global.test.tsx` "menus count their items"; `transitions.test.ts` "the recommended next status"; laws-issue "the
  properties come in labelled groups and the rare ones are folded behind a count", "the New issue dialog shows the essentials first",
  "typing / in the description lists the blocks in groups"; laws-views "rare bulk changes are folded", "a milestone row keeps Edit and
  Delete in its menu"; laws-feeds "a new dashboard starts from the recommended set".
- **Known limits.** Other settings rows may still show two or three actions side by side; a public board's row keeps Edit in view and
  puts Rotate link, Revoke or Reactivate and Delete… (last, under a line) in its "…" menu (`admin/Publications.tsx`). The editor's
  grouped "/" menu draws its own groups (the unused `MenuGroup` was removed).

### 5. Jakob's law
People expect a product to work like the others they already use.
- **Rule.** Mainstream conventions: left navigation, logo top left, account in the navigator foot or top right, ⌘K / Ctrl K palette, "/"
  focuses search, Esc closes, Enter submits, Ctrl/⌘ Enter submits multi-line text and any dialog, click outside closes popovers,
  underlined links, standard controls, dialog footers ending Cancel then the action at the right. Old paths keep working.
- **Where.** `shortcuts.tsx` ("/" for search; "Keyboard shortcuts" in the account menu, `Shell.tsx`); `keyboard.ts` (`isSubmitChord`);
  `forms.tsx` (Ctrl/⌘ Enter from a textarea); `Dialog.tsx` (`DialogActions`, `FormActions`); settings section aliases (`aliases` in
  `admin/Settings.tsx`); New issue's "Create another" (`CreateIssue.tsx`).
- **Tested.** `ux/primitives.test.ts` "submit chord"; laws-shell "shortcuts are learnt in context: / goes to search, and the account
  menu lists every key"; laws-settings "sign-in: the conventions people know", "settings: … and old addresses"; laws-issue (Cancel beside
  the primary in New issue).
- **Known limits.** In the comment box Enter still sends and Shift+Enter breaks the line (kept from ADR 0086; Ctrl/⌘ Enter sends too),
  while other multi-line fields use Ctrl/⌘ Enter. Page forms off `FormActions` that end with a way out put it first and
  the action last, as dialogs do (consent in `Auth.tsx`, plugin install, the editor's link field, a reply's Cancel, New issue, a
  transition's Back); this was checked by the buttons' words (Cancel, Back), so a form whose way out is worded otherwise may still differ.

### 6. Miller's law
Working memory holds about 7 (±2) items; chunk content, and do not use the number to cap what people need.
- **Rule.** Long sets come in labelled groups of about 5–9 or fewer; long codes are shown in groups; lists are never capped, they say how
  many more there are.
- **Where.** Navigator groups Personal and Workspace (`Shell.tsx`); settings sections in six groups of at most four (`admin/Settings.tsx`);
  issue properties in groups (`IssueProperties.tsx`; empty custom fields fold past 7); My work groups show 7 rows then "Show n more"
  (`CHUNK` in `Personal.tsx`); dashboard list widgets default to 7 rows (`Dashboards.tsx`); a project's settings in four groups of at most
  five parts (`admin/Projects.tsx`); secrets, tokens and keys shown once in groups of four that copy without spaces, the kind prefix kept
  whole (`Secret` and `secretGroups` in `admin/common.tsx`, used by `Tokens.tsx`, `Account.tsx`, `admin/GitHub.tsx` and `TokenNotice`
  for invitation and reset tokens); menus filter past 7 items (`ux/Menu.tsx`).
- **Tested.** laws-settings "settings: groups of at most seven", "API tokens: … the secret is shown once in groups that copy whole";
  laws-shell navigator test; laws-feeds My work test; `admin/common.test.ts`
  (`secretGroups`); laws-settings "project settings: one group of parts at a time …".

### 7. Paradox of the active user
People start using a product at once and do not read manuals; help must be in context.
- **Rule.** No tutorial walls. Every empty state says what belongs there and offers the one action to start. Non-obvious controls carry a
  tooltip with their shortcut; hints stand next to fields; defaults make the first try work.
- **Where.** `tooltip.ts` (`tip(text, keys)`), `ux/Button.tsx` (`IconButton shortcut`), `Tip.tsx` (`InfoTip`); `EmptyState.tsx`, also
  for the empty lists of settings (pipelines, public boards, recurring issues, providers, agent profiles, issue types, fields, workflows,
  rules, templates), each saying what belongs there and where to start; the first-run steps with a prefilled workspace name
  (`Shell.tsx`); `NoProjects.tsx`; "Find a setting" (`admin/Settings.tsx`); server settings named only inside an `InfoTip` "What to ask
  the server operator" (`admin/AI.tsx`, `admin/Plugins.tsx`, `admin/Publications.tsx`), not in the page's own words.
- **Tested.** laws-shell "shortcuts are learnt in context", "an empty workspace shows the way to a first issue", "a search that finds
  nothing, or is too long, still has a way on"; laws-settings "settings: … a filter that opens the first match".
- **Known limits.** A few small lists still say only "No … yet." (a recurring issue's occurrences in `admin/Recurrences.tsx`). Why a
  view menu's item is unavailable (`ViewList.tsx`) is a `tip()` bubble, so it is still seen only on hover or focus. The `pattern` inputs
  (workspace, import and project slugs, project keys, a public board's slug, a recurrence's days of the month, a type key) say their form
  in the hint under the field, which `Form` reads for its message; none carries `title=`.

### 8. Pareto principle
About 80% of the effect comes from 20% of the causes; put effort where most people benefit.
- **Rule.** The daily loop (capture, find, move, finish an issue; see what agents need) is the most prominent, fastest path; rare
  capability is demoted, never deleted.
- **Where.** Navigator group Personal first (My work, Inbox, Approvals, My issues); "Assigned to me" one press on every filter bar
  (`FilterBar.tsx`); Most used filter fields first; the bulk bar's Status, Add assignee and Priority in view; the issue view's next step
  (`NextStep` in `Transitions.tsx`); My work's "Needs you now" (`Personal.tsx`); Board's column "+" and "Add issue" (`Board.tsx`).
- **Tested.** laws-feeds "My work leads with the decisions waiting for the person"; laws-views "Assigned to me is one press".

### 9. Parkinson's law
A task swells to fill the time it is given; autofill and remembered values shorten it.
- **Rule.** Prefill what can be known (project, type, status of the column, last-used values); correct `autocomplete` on every auth and
  account field; a title alone is enough to create; drafts are kept.
- **Where.** `ux/remember.ts` (`fill.email()`, `.newPassword()`, `.oneTimeCode()` and the rest; `lastUsed`, `rememberLastUsed`;
  `useRecent`); `CreateIssue.tsx` (last project and type, "Create another", drafts with a "Draft" marker on New issue in `Shell.tsx`);
  `QuickCreate.tsx` (last type per project); a board column's composer creates in that column's status (`Board.tsx`).
- **Tested.** laws-views "a column's + adds a card in that column, title only, and stays open for the next"; laws-issue "Create another
  keeps it open for the next"; laws-settings "sign-in: … filled in by the browser"; laws-shell "it marks a kept draft".
- **Known limits.** None found in the code (the unused `useLastUsed` hook was removed; callers use `lastUsed`/`rememberLastUsed`).

### 10. Postel's law
Be liberal in what you accept and conservative in what you send.
- **Rule.** Normalise before validating: whitespace, email case and display names, codes and keys pasted with spaces, dashes or dots,
  issue keys in any case or as a link, numbers with commas, dates in many formats and words. Never refuse what can be understood; a
  refusal is at the field, says how to fix it and clears nothing. What is sent stays strict.
- **Where.** `forms.tsx` (`Form` sets `noValidate`, normalises by `data-normalise` and `pattern`, then validates); `ux/forgiving.ts`
  (`parseDate`, `parseNumber`, `normaliseEmail`, `compactCode`, `digitsOnly`, `normaliseIssueKey`, `tidyText`); `typedDate.ts`
  (`parseDateTime`, `parseTime`); `DatePicker.tsx` (`TypedDate`), used by milestones, bulk dates, the schedule's Dates dialog and date
  custom fields; `FilterBar.tsx` (typed date chips); `csv.ts` and `CsvImport.tsx` (semicolons, tabs, Windows-1252, loose dates rewritten
  to strict CSV before sending); `Search.tsx` and `CommandPalette.tsx` (keys in any form, one-typo forgiveness in `commands.ts`);
  `admin/repositoryName.ts`, `gitRef.ts` (a pasted URL reduced to what is needed). Settings: typed dates in the recurrence's Starts
  (`data-normalise="date"`) and the automation schedule's Starting (`parseDate`, `admin/Automations.tsx`), typed dates and times in the
  audit log's From and Before and in date-time field bounds (`zonedInput` in `admin/zoned.ts`: "2026-12-31 17:00", "12/31 5:30 pm",
  "yesterday"); number fields are text fields with `data-normalise="number"` ("1,234" is read), and those held in state use `CountInput`
  (`forms.tsx`: a transition's approvals, a dashboard widget's row limit and days); times of day are `TimeField` (`forms.tsx`, `parseTime`
  in `ux/forgiving.ts`: "9", "9am", "0900", "21.30", saying "Read as 21:30.") in a recurrence's Time, the backup schedule's Time (UTC) and
  an automation schedule's At; slugs and keys are tidied when the field
  is left (workspace, project, import and public-board slugs, project keys and type keys: `slugify`, `typeKeyOf` or upper-casing, on blur).
- **Tested.** `ux/forgiving.test.ts`; `forms.dom.test.tsx` "turns the browser's own check off and refuses at the field … keeping what
  was typed"; `ux/global.test.tsx` "forms check themselves, forgiving first"; `typedDate.test.ts`; `csv.test.ts`; `search.test.ts`;
  `admin/repositoryName.test.ts`; `gitRef.test.ts`; `admin/zoned.test.ts`; laws-issue "a due date is typed in words"; laws-views "a due
  date is typed in words", "a semicolon file with US dates imports"; laws-shell "the search box opens an issue key typed any way".
- **Known limits.** No `type="number"` or `type="time"` field is left in `apps/web/src`. Two time parsers exist: `parseTime` in
  `ux/forgiving.ts` (fields) and the stricter one in `typedDate.ts` (inside a typed date and time, where "2027" must not read as 20:27).

### 11. Tesler's law
Every system has complexity that cannot be removed; the system, not the user, should carry it.
- **Rule.** Smart defaults, inferred values, housekeeping in one action, and recovery instead of prevention: a reversible action happens
  at once with Undo; a blocked action says why and what to do.
- **Where.** `announce.tsx` (`{ undo }`, 10s, Ctrl/⌘ Z); `trash.ts` (`useUndoTrash`, restores parents before sub-issues);
  `IssueMenu.tsx` (Move to trash without a confirmation); `IssueList.tsx` (bulk trash with Undo); `Board.tsx` (a move between columns);
  `Transitions.tsx` (status changes); `CreateIssue.tsx` (Undo moves a just-created issue to the trash); `IssueLinks.tsx` (relation
  removal); `GitLinks.tsx` (unlink); `Personal.tsx` (mark read or unread, snooze, Done and Back to inbox, ADR 0212); `AgentRuns.tsx` (approving an issue); `Dashboards.tsx`
  (removing a widget); `BoardSettings.tsx` (removing a column before saving). Settings: archiving or deleting a project and changing
  another person's project role (`admin/Projects.tsx`), demoting another workspace member when nothing else is lost
  (`admin/Access.tsx`), an instance administrator deleting a workspace (`Workspaces.tsx`), turning a
  custom field off (`admin/Config.tsx`), turning open transitions on or off (`admin/Workflows.tsx`), revoking or reactivating a public
  board (`admin/Publications.tsx`), binding an issue type to another workflow (`admin/ProjectTypes.tsx`; it asks first only when the type leaves
  the built-in default, which cannot be taken back) and no longer requiring
  two-step verification (`TwoFactor.tsx`) happen at once with Undo; the workflow binding, a member's role and a project grant's role
  are `SearchSelect`s that commit on pick. `App.tsx` renders the `Announcer` on every page, not only in the workspace shell, so the toasts
  and Undo of `/account` and `/admin` show as well.
- **Tested.** `ux/primitives.test.ts` "keeps a toast with a button at least ten seconds"; laws-views "a row's Move to trash asks nothing,
  and the toast's Undo brings the issue back", "a card moved into Done … with Undo"; laws-issue "its move is undone from the toast",
  "removing a relation asks nothing and is undone from its toast"; laws-feeds "the inbox marks read at once and can undo it", "a
  notification is snoozed or marked done at once … and comes back with Undo".
- **Known limits.** Only an issue with sub-issues still asks before the trash (a restore would not reattach them). What the person doing
  it could not undo still asks: an owner deleting their own workspace (only an instance administrator can restore it, `Workspaces.tsx`),
  stepping down one's own workspace role (`admin/Access.tsx`) or one's own project role or access (`admin/Projects.tsx`). Demoting another
  workspace member happens at once with Undo (sets the role back), except a move to guest (it drops their manager and contributor
  grants) or a demotion that revokes invitations they sent: neither comes back with the role, so those still ask (`admin/Access.tsx`).
  Administrative actions without a restore endpoint keep a confirmation (server).

### 12. Occam's razor
Prefer the simplest solution; remove elements until nothing more can go without losing function.
- **Rule.** No duplicate controls, no decorative dividers that carry no grouping, no text that restates the obvious. Function is never
  removed.
- **Where.** The navigator's New issue is one button (the split caret is gone; New project is only the "+" beside Your projects,
  `Shell.tsx`); issue properties are grouped by space and cards, without rules between rows (`css/issue-view.css`); on the narrowest
  phones the header's Copy link hides because the "…" menu has it (`css/issue-view.css`, 26em).
- **Tested.** laws-shell New issue test (one New issue in the top bar only while the navigator is hidden).
- **Known limits.** A project board shows New issue three ways on purpose: the shell's tinted one, the view head's filled one, and a
  column's "+" and "Add issue" (which create in that column).

### 13. Choice overload
Too many options overwhelm; offer search and filtering up front, recent and suggested first, and side-by-side comparison.
- **Rule.** A native `<select>` only for a fixed list of 7 or fewer. Anything data-driven or longer is a `SearchSelect`; menus, select
  popups and pickers filter past 7 rows and list recent picks first; filters are progressive (field, then value); comparable options are
  `CompareChoice` cards.
- **Where.** `ux/SearchSelect.tsx` (move dialog Column and Position "After a card" in `Board.tsx`, bulk bar in `IssueList.tsx`, run
  filters in `AgentDashboard.tsx`, Run agent in `AgentRuns.tsx`, Inbox Kind in `Personal.tsx`, the top-bar workspace switcher in
  `Shell.tsx`, a list's sort once custom fields take it past 7 in `IssueList.tsx`; in settings the data-driven choices: people, roles,
  workflows, templates, connections, service identities, statuses, labels, budget scopes, field kinds, the audit log's actor). A
  `SearchSelect`'s popup has no role or name of its own; its listbox takes the control's label, so a closed popup never answers to it.
  `SelectPopup.tsx` and `Picker.tsx` (`recentKey`, `recommended`; the "Recommended" tag is drawn by CSS, `aria-hidden`, and reaches
  assistive technology through `aria-describedby`, so an option's name stays its plain label); `useRecent` (`ux/remember.ts`) writes a
  pick at once, so a picker or palette that closes in the same moment still remembers it; `ux/Menu.tsx` (filter past 7); the navigator's project
  filter and 3 most recent past 7 projects; `ux/Compare.tsx` (`Tokens.tsx` purposes, roles in `admin/Access.tsx` and
  `admin/Projects.tsx`, merge policy in `admin/AgentProfiles.tsx`).
- **Tested.** `ux/global.test.tsx` "SearchSelect"; `ux/primitives.test.ts` "recent first"; laws-settings "members: the roles to invite
  with stand side by side", "API tokens: a purpose sets the scopes"; laws-shell palette and navigator tests. Browser specs pick a
  `SearchSelect` through its combobox and options with the helpers `choose()` and `searchSelect()` in `apps/web/e2e/helpers.ts`.
- **Known limits.** At e252242, 48 native `<select>` elements remain in `apps/web/src` (one of them the `StoredSelect` wrapper in
  `admin/common.tsx`, used twice). Nearly all are fixed lists of 7 or fewer (sort and grouping choices, frequencies, units, visibility,
  priorities, scopes, yes/no); a list's sort is native only while it has 7 options or fewer. Three take their options from data and can
  be longer: quick create's type select (the project's active types, `QuickCreate.tsx`), a single-select custom field's value
  (`CustomFields.tsx`) and a plugin setting with an `enum` (`StoredSelect` in `admin/Plugins.tsx`).

### 14. Cognitive bias
People take mental shortcuts; design so the shortcut leads to the right result.
- **Rule.** Defaults are the safe choice; a confirmation names the object and the consequence, opens on Cancel and never labels its
  button "OK" or "Yes"; yes and no in a decision carry equal weight; failures, overdue items and errors are shown as plainly as successes.
- **Where.** `confirm.tsx` (`ask` with `object`, `detail`, `action`); approval cards in `AgentRuns.tsx` (what each answer does, Approve
  and Reject both outlined); `ux/Result.tsx` (`ErrorState`); failed runs on `AgentDashboard.tsx`; overdue in My work (`Personal.tsx`).
- **Tested.** `ux/primitives.test.ts` "never labels a destructive button OK or Yes"; laws-feeds "an agent request says what each answer
  does, and saying no is as plain as saying yes", "a failed run ends on what happened, what was kept and the way on".

## Principles

### 15. Chunking
Information broken into meaningful groups is easier to take in.
- **Rule.** Every page is titled sections; long forms are fieldsets under headings; long text and codes are broken up.
- **Where.** `ux/Layout.tsx` (`Section`, `FieldGroup`); issue properties (`PropGroup` in `IssueProperties.tsx`); activity separated by
  day (`Activity.tsx`, `css/activity.css`); a run's activity chunked by stage (`AgentDashboard.tsx`); settings groups, a project's settings
  one group at a time under captioned links (`admin/Projects.tsx`), field forms in groups (`admin/Config.tsx`).
- **Tested.** laws-issue "the properties come in labelled groups"; laws-settings "project settings: one group of parts at a time".

### 16. Cognitive load
Cut whatever mental effort does not serve the task.
- **Rule.** One primary purpose and one filled button per screen; the same control at the same place on every screen; plain words; no
  decoration or motion that does not inform.
- **Where.** View header order (switcher, name, tools, primary) in `ProjectHeader.tsx` and `css/board.css`; the one-filled-button rule
  (see Von Restorff); wording rules in `docs/06-web-design.md`; motion only on state changes (`tokens.css`).
- **Tested.** Indirectly by the specs that check the one filled button and placement (laws-issue, laws-shell).
- **Known limits.** Some settings still show internal identifiers: a status's id beside its name in the workflow editor
  (`admin/Workflows.tsx`) and an automation's steps named "Step <node id>" (`admin/Automations.tsx`).

### 17. Doherty threshold
Respond within 400ms; perceived speed matters as much as real speed.
- **Rule.** Every action is acknowledged at once: a busy state on its control, an optimistic update when reversible, a skeleton shaped
  like the content for any wait (shown after 150ms, fully in by 300ms), determinate progress where the server reports it, no layout shift.
- **Where.** `ux/Skeleton.tsx`, `loading.tsx` (`PageLoading`, `Loading` with `shape`; `useShownAfter`); `ux/Button.tsx` and
  `button[aria-busy="true"]` in `styles.css`; `Form` sets `aria-busy` on its submitter; optimistic moves (`Board.tsx`), mark read
  (`Personal.tsx`); each dashboard widget its own skeleton (`Dashboards.tsx`); the issue's skeleton (`IssueSkeleton` in `IssueDetail.tsx`).
- **Tested.** `ux/global.test.tsx` "waits take the shape of what comes"; laws-views "a card moved into Done is said to be done, at once";
  laws-feeds "the inbox marks read at once".
- **Known limits.** Imports show an indeterminate bar (server). A spinner beside words remains by design for a wait inside a line
  (`Loading inline`, as `LoadFailed.tsx`'s "Trying again…"; a late part in `late.tsx`) and for a code chunk whose page is unknown
  (`shape="spinner"`).

### 18. Flow
Match challenge to skill, give feedback, remove friction, keep things discoverable.
- **Rule.** No blocking dialog when an inline or undoable path exists; focus stays where work continues; every action is confirmed
  visibly (toast, live region, inline state); a keyboard path for everything; no dead ends.
- **Where.** `announce.tsx`; `focus.ts` (`focusAfter`, `nextRow`); the next step that opens the status list under itself, also with the
  properties hidden (`NextStep` in `Transitions.tsx`); Inbox keys J, K, E, D or Y (Done), H (snooze), Enter, and triage that puts a
  notification away until later or for good without leaving the list (snooze and Done, `Personal.tsx`, ADR 0212); list keys
  (`listKeys.ts`); `LoadFailed.tsx`, `NotAvailable.tsx`.
- **Tested.** laws-issue "a next step that needs something first opens the status list under itself, also with the properties hidden";
  laws-feeds inbox tests (by button and by keyboard; snooze and Done with D and Undo); laws-shell "a search that finds nothing … still has
  a way on".

### 19. Mental model
Design to match what people already believe about how things work.
- **Rule.** Things are named and placed as people think of work (project › issue; a board is columns of statuses; a setting lives where
  its object lives); one concept has one name and one icon; system state is visible.
- **Where.** "Projects" for the workspace's landing page (was "All projects", `Shell.tsx`); a project's archive and delete in its danger
  zone at the end of its Project group, apart from Save project (`admin/Projects.tsx`); "This device" for the current session
  (`Account.tsx`); `Marker` for unsaved and draft states; the live-updates status in the top bar.
- **Tested.** laws-shell navigator test; laws-settings "account: … this device named", "project settings: … the danger zone last in its
  group, apart from Save project".

### 20. Selective attention
People filter what they see to what serves their goal; avoid banner blindness and change blindness.
- **Rule.** Notices stand in the flow next to what they concern, never as promo-style banners; a change caused elsewhere is cued (a
  frame and a polite announcement), one at a time.
- **Where.** `ux/changed.ts` (`flashChanged`, `useFlashOnChange`); `Watched` rows in `IssueProperties.tsx` (a value someone else
  changed); a card moved into Done (`Board.tsx`); the 2.0 upgrade notice as an in-flow `Notice` only on My work, the Projects page and the
  page without a workspace (`UpgradeNotice` in `Shell.tsx`, `startsDay` in `route.ts`); `ux/Notice.tsx`; the Inbox keeps only what
  still needs the person: snoozed and archived notifications wait under their own filters, out of the list and of every unread count,
  and a snoozed one returns, unread, at its time (`Personal.tsx`, ADR 0212).
- **Tested.** laws-views "a card moved into Done is said to be done"; laws-issue "its move is undone from the toast" (the status row's cue);
  laws-feeds snooze and Done test; `TestNotificationSnoozeAndArchive` (counts leave out what is put away).

### 21. Working memory
People hold a few chunks for 20–30 seconds; prefer recognition over recall and carry context between screens.
- **Rule.** Never make people remember what a previous screen said: dialogs about an issue name it, pages have breadcrumbs, the filter
  and sort in effect are visible, recent searches and commands come back, drafts are kept, pickers show the current value.
- **Where.** `Dialog.tsx` (`context`; the move dialog names the issue's title); `ux/Breadcrumbs.tsx` (pages and the settings trail);
  the sort chip in `FilterBar.tsx`; recent searches (`Search.tsx`) and recent commands (`CommandPalette.tsx`); "Unsent comment" in
  `Activity.tsx`; "Draft" on New issue (`Shell.tsx`); `SelectPopup.tsx` checks the current value; a list that goes on says how much is
  shown of how many ("The latest 50 of 62 shown.", `Activity.tsx`, ADR 0210), so nobody has to keep count.
- **Tested.** laws-shell "the palette … lists recent commands first", "the search box … offers the last searches again"; laws-views
  "the sort in effect is a chip"; laws-issue "older comments and replies say how many remain".

## Gestalt

### 22. Law of common region
Elements inside one bounded area are seen as a group.
- **Rule.** Related controls and content share one bordered or tinted container; unrelated things never share one.
- **Where.** `Section` tones and `FieldGroup bordered` (`ux/Layout.tsx`); the issue's property groups drawn as cards
  (`css/issue-view.css`); bordered groups on My work, Inbox, Approvals and Agents (`css/feeds.css`); approval cards (`AgentRuns.tsx`);
  `Toolbar`; every part of a settings or account page is a framed card (`.panel` inside `.settings-content` and `.account-page`,
  `css/settings.css`; a part inside a part stays plain, so frames never nest).
- **Tested.** laws-issue properties test.
- **Known limits.** Dashboards' new-dashboard form is a bordered `Section` and the first-run panel (`NoProjects.tsx`) has its own frame
  (`.first-run`); `.panel` (`styles.css`) is still only a top divider where other pages use it.

### 23. Law of proximity
Things near each other are seen as related.
- **Rule.** `--gap-label` < `--gap-field` < `--gap-group` < `--gap-section`; an action sits next to what it acts on; helper and error text
  hug their field.
- **Where.** Tokens; `Field`, `FieldGroup`, `Form` errors at the field (`forms.tsx`); `css/ux.css`.
- **Tested.** `tokens.test.ts` "spacing encodes relation".
- **Known limits.** As under the aesthetic-usability effect: area CSS outside settings still spaces partly with raw values on a 4px grid
  rather than the ladder.

### 24. Law of Prägnanz
People read ambiguous or complex images in their simplest form.
- **Rule.** Simple, regular shapes: aligned grids, consistent column edges, simple icons, no ornate graphics.
- **Where.** `Steps` line inset from the first mark's centre to the last (`ux/Progress.tsx`, `css/ux.css`); fixed property slots in issue
  rows so dates and avatars line up (`IssueRows.tsx`); Schoty's own icon set.
- **Tested.** `ux/global.test.tsx` "Steps reach the last mark".

### 25. Law of similarity
Things that look alike are seen as related and as doing the same thing; links must look unlike plain text.
- **Rule.** One button system, one chip system, one row style, one input style, one inline-error style, one progress bar; links
  recognisable without hovering.
- **Where.** `styles.css` (buttons `.primary`/class-less, `.secondary`, `.quiet`, `.tinted`, `.danger-fill`, `.quiet.danger`; links
  underlined in text, hints and notices, `button.link`); `.field-error` draws the same icon, tint and edge as `notice error at-field`;
  `Checklist` uses the same `.ux-bar` as `Progress`.
- **Tested.** The specs drive controls by role and name; laws-issue checks the next step's class.
- **Known limits.** The epic and milestone bars (see aesthetic-usability effect).

### 26. Law of uniform connectedness
Elements joined by a line, colour or frame are seen as more related.
- **Rule.** Connecting lines or frames wherever order or hierarchy matters.
- **Where.** `ol.ux-timeline` (`css/ux.css`): status history (`StatusHistory.tsx`), a run's stages (`AgentDashboard.tsx`), pipeline
  stages (`admin/Pipelines.tsx`); one line through the activity's avatars (`css/activity.css`); depth guides for sub-issues nested under
  their parent in lists while no sort is chosen (`IssueRows.tsx`, `lists.ts`, `css/lists.css` `[data-depth]`); the `Steps` line;
  segmented controls sharing one frame.
- **Tested.** laws-views "a sub-issue stands under its parent"; laws-feeds "a run at work shows its stages … joined in order".
- **Known limits.** The sub-issue list draws a guide line (`css/subissues.css`) but shows direct children only, flat; the unused
  `ul.ux-tree` class was removed.

## Cognitive effects on memory and attention

### 27. Peak-end rule
Experiences are judged by their peak and their end; bad moments are remembered more.
- **Rule.** Completions are clear and calm (the result and the next step); failures are humane (what happened, what was kept, how to
  recover, never a code alone); the last screen of every flow is designed.
- **Where.** `ux/Result.tsx`; "Schoty is set up" with Open Schoty (`Auth.tsx`); the demo project is ready (`Seed.tsx`); the CSV import's
  Done step (`CsvImport.tsx`); a succeeded or failed run (`AgentDashboard.tsx`); the issue's completion note after Done, with Open
  parent or Back to the list (`Completed` in `IssueDetail.tsx`); "KEY is done." on the board (`Board.tsx`); `Alert` with `kept` and the
  way on for known codes (`wayOn` in `forms.tsx`); "Nothing needs you right now" on My work; accepting an invitation ends on "You joined
  <workspace>" (or "Your account is ready") with Open now, then opens it by itself after 1.6s (`Auth.tsx`); creating a workspace ends on
  "<name> is ready" (`SuccessState` in `Workspaces.tsx`).
- **Tested.** laws-issue "finishing one ends on a calm note with the next step"; laws-views "a card moved into Done", "a save ends on a
  way to its issues", "imports in steps and ends in its result"; laws-feeds failed run test.
- **Known limits.** Deleting one's own workspace and an instance administrator joining a workspace as owner end on a page load
  (`location.assign` in `Workspaces.tsx`), not on a designed last screen.

### 28. Serial position effect
The first and last items of a series are remembered best.
- **Rule.** In every navigation, toolbar, menu and tab row the most important items come first and last; the least used sit in the
  middle; destructive items come last, set apart.
- **Where.** Navigator: workspace and New issue first, Personal next, Settings and the account at the foot (`Shell.tsx`); `MoreMenu`
  forces danger items last; the bulk bar ends with Move to trash (`IssueList.tsx`); the format toolbar ends with "More formats"
  (`Editor.tsx`); the issue header ends with the next step.
- **Tested.** laws-views milestone test (Delete last); laws-feeds failed run test (Requeue first, the rest in its menu).

### 29. Von Restorff effect
The item that differs is the one remembered; use emphasis sparingly and never by colour alone.
- **Rule.** Exactly one filled button per view or dialog: the view's own primary. The shell's New issue is `.tinted` (accent tint and
  edge, weight 600, its "+"), never filled. Danger styling only on destructive actions. Emphasis always has a non-colour cue too; no
  emphasis by motion without honouring reduced motion.
- **Where.** `styles.css` (`.tinted`, button classes); `NewIssueButton` in `Shell.tsx`; `NextStep` (`Transitions.tsx`, the issue view's
  primary); the board's transition dialog (`Board.tsx`, the recommended move filled); the bulk bar's Apply (outlined in the bar, filled
  in the phone's sheet, `IssueList.tsx`); approval cards (all outlined, `AgentRuns.tsx`); `ux/README.md` §2. On a page of several forms
  (the account page, token forms, an open row editor in settings) each submit is `.secondary.edit-primary`: outlined at rest and filled
  only while focus is in its form (`css/settings.css`), so only the form being edited has a filled button; a project's settings show one
  group at a time, each with its one primary.
- **Tested.** laws-shell "New issue is the shell's tinted create button, not a fill"; laws-issue "the recommended next status is the one
  filled button"; `apps/web/src/accent.test.ts` ("keeps AA contrast on its own tints": `--accent-text` on `--accent-tint`, the tinted button's
  colours, for every accent in both themes).
- **Known limits.** No automated check counts filled buttons per rendered view; the rule is enforced by review and by the specs above.

### 30. Zeigarnik effect
Unfinished tasks are remembered better than finished ones; show that more exists and that something is half done.
- **Rule.** Unfinished things carry a visible marker and a way to resume; lists that continue say so with a count.
- **Where.** `ux/Marker.tsx`: "Draft" on New issue (`Shell.tsx`), "Unsent comment" (`Activity.tsx`), "Not saved" (`SaveBar` in
  `admin/common.tsx`, which also stays at the bottom of the window while its form holds changes; inline rename editors, drafts of
  workflows, pipelines and automations, issue type configs) and "Not saved yet" on the description (`IssueProperties.tsx`, where custom field rows also say "Not saved"), "Waiting for you" (`AgentRuns.tsx`, `AgentDashboard.tsx`; waiting runs listed first), "Ready to
  release" (`Milestones.tsx`); "Snoozed until Tue 9:00 AM" on a snoozed notification (`Personal.tsx`, ADR 0212); "Show n more"
  (`Personal.tsx`, list groups); `LoadMore.tsx` with `remaining` from the server's totals (ADR 0210: the inbox, referenced-by, the trash,
  a run's events); the issue's Activity says "The latest N of M shown." and "Show n older comments / changes / entries", a thread
  "Show n older replies" (`Activity.tsx`, `olderCount` in `historyLines.ts`); a server without totals keeps the words without a number.
- **Tested.** laws-feeds My work test ("marked"); laws-settings "workspace settings: changes not saved are marked, kept in reach, and
  leaving asks first"; laws-shell kept-draft test; laws-issue "older comments and replies say how many remain"; qa5-server P13-001
  ("The latest 50 of 62 shown.", "Show 12 older entries"); `historyLines.test.ts` (`olderCount`), `LoadMore.test.ts` (`remaining`);
  `TestCommentAndActivityTotals`, `TestAgentRunEventTotal`, `TestIssueReferencesAndReferencedBy` (totals equal what paging finds; a
  reader who cannot see an item does not count it).
- **Known limits.** The audit log and "Issues waiting for your approval" keep a bare "Load more" or a "+": their counts are not cheap
  (ADR 0210, "Left without a total").

## Before you add a control

Answer each before a change is merged. A "no" needs a fix or a line in "Known limits" above.

1. **Size and room.** Is it at least 32×32 with a mouse and 44×44 for touch (`--target`), or does it have a hit area that big? Is it at
   least 8px (`--gap-inline`) from the next separate target?
2. **Weight.** Does the view or dialog still have exactly one filled button? Is this action `.secondary` or `.quiet` unless it is the
   view's primary? Is red used only for something destructive, with a word or icon as well?
3. **Choices.** Is a list data-driven or longer than 7? Use `SearchSelect`, a filtered menu or `Picker`, with `recentKey`, and mark the
   recommended option. Rare actions go in `MoreMenu`, destructive ones last.
4. **Input.** Is the field inside `Form` (no native bubbles)? Does it accept the ways people write the value (`data-normalise`, `parseDate`,
   `normaliseIssueKey`), say at the field how to fix a refusal, and keep what was typed? Does it carry the right `fill.*` attributes and a
   sensible prefill?
5. **Reversible?** Then do it at once and offer Undo through `announce(…, { undo })`. Use `ask()` only when it cannot be undone, naming
   the object and the consequence.
6. **Waiting.** Does the control show busy at once (`Button busy` or `aria-busy`)? Does any wait draw a skeleton shaped like the content,
   with no layout shift?
7. **Steps and ends.** Does a multi-step flow show `Steps`, and does it end on `SuccessState` or `ErrorState` rather than a redirect?
8. **Grouping.** Are related things in one region (`Section`, `FieldGroup`), spaced by the ladder, in groups of about seven or fewer?
9. **Context and state.** Does a dialog name what it is about? Are half-done states marked (`Marker`)? Is a change elsewhere cued
   (`flashChanged`)?
10. **Conventions and help.** Does it behave as people expect (Esc, Enter, Ctrl/⌘ Enter, links underlined)? Does a non-obvious control
    have a `tip()` with its shortcut? Does an empty state offer the one starting action?
11. **Tests.** Is the behaviour covered by a unit test or a `laws-*` spec, and does `docs/06-web-design.md` describe it?

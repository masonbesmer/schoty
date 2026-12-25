---
name: Schoty
description: A calm, dense workbench for running your own work and the agents you hand it to.
colors:
  signal-blue: "#0c66e4"
  on-signal: "#ffffff"
  focus-blue: "#2f7cf6"
  bench-grey: "#f4f5f7"
  paper-panel: "#ffffff"
  lane: "#f6f7f9"
  ink: "#1b1f27"
  muted: "#575e6b"
  faint: "#626978"
  line: "#e3e5ea"
  line-hover: "#c9ccd3"
  control-line: "#858b97"
  notice: "#eef3fd"
  current-tint: "#dde7f5"
  danger: "#b42318"
  danger-subtle: "#fef3f2"
  warn: "#a54800"
  success: "#1b6e44"
  status-backlog-bg: "#dcdfe4"
  status-backlog-fg: "#44546f"
  status-todo-bg: "#dcdfe4"
  status-todo-fg: "#172b4d"
  status-active-bg: "#cce0ff"
  status-active-fg: "#0055cc"
  status-done-bg: "#baf3db"
  status-done-fg: "#216e4e"
  status-canceled-bg: "#f1f2f4"
  status-canceled-fg: "#44546f"
  cat-backlog: "#7d8490"
  cat-todo: "#697080"
  cat-active: "#2f6fde"
  cat-done: "#1f8a5b"
  cat-canceled: "#7d8490"
typography:
  page-title:
    fontFamily: "-apple-system, BlinkMacSystemFont, \"Segoe UI Variable Display\", \"Segoe UI\", Roboto, Ubuntu, \"Helvetica Neue\", sans-serif"
    fontSize: "1.429rem"
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: "-0.011em"
  section:
    fontFamily: "-apple-system, BlinkMacSystemFont, \"Segoe UI Variable Display\", \"Segoe UI\", Roboto, Ubuntu, \"Helvetica Neue\", sans-serif"
    fontSize: "1.143rem"
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: "-0.011em"
  title:
    fontFamily: "-apple-system, BlinkMacSystemFont, \"Segoe UI Variable Text\", \"Segoe UI\", Roboto, Ubuntu, \"Helvetica Neue\", sans-serif"
    fontSize: "1rem"
    fontWeight: 500
    lineHeight: 1.38
  body:
    fontFamily: "-apple-system, BlinkMacSystemFont, \"Segoe UI Variable Text\", \"Segoe UI\", Roboto, Ubuntu, \"Helvetica Neue\", sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.43
  label:
    fontFamily: "-apple-system, BlinkMacSystemFont, \"Segoe UI Variable Text\", \"Segoe UI\", Roboto, Ubuntu, \"Helvetica Neue\", sans-serif"
    fontSize: "0.857rem"
    fontWeight: 500
    lineHeight: 1.4
    fontFeature: "\"tnum\""
  caption:
    fontFamily: "-apple-system, BlinkMacSystemFont, \"Segoe UI Variable Text\", \"Segoe UI\", Roboto, Ubuntu, \"Helvetica Neue\", sans-serif"
    fontSize: "0.786rem"
    fontWeight: 600
    lineHeight: 1.6
  mono:
    fontFamily: "ui-monospace, SFMono-Regular, \"Cascadia Mono\", Consolas, monospace"
    fontSize: "0.786rem"
    fontWeight: 500
    lineHeight: 1.6
rounded:
  sm: "4px"
  default: "6px"
  md: "8px"
  xl: "12px"
  pill: "999px"
spacing:
  "1": "0.25rem"
  "2": "0.5rem"
  "3": "0.75rem"
  "4": "1rem"
  "6": "1.5rem"
  "8": "2rem"
  target: "2rem"
  target-lg: "32px"
  row: "32px"
  target-touch: "44px"
components:
  button-primary:
    backgroundColor: "{colors.signal-blue}"
    textColor: "{colors.on-signal}"
    rounded: "{rounded.default}"
    padding: "3px 0.75rem"
    height: "{spacing.target}"
  button-secondary:
    backgroundColor: "{colors.paper-panel}"
    textColor: "{colors.ink}"
    rounded: "{rounded.default}"
    padding: "3px 0.75rem"
    height: "{spacing.target}"
  button-quiet:
    backgroundColor: "transparent"
    textColor: "{colors.muted}"
    rounded: "{rounded.default}"
    padding: "3px 0.5rem"
    height: "{spacing.target}"
  input:
    backgroundColor: "{colors.paper-panel}"
    textColor: "{colors.ink}"
    rounded: "{rounded.default}"
    padding: "3px 0.625rem"
    height: "{spacing.target}"
  board-card:
    backgroundColor: "{colors.paper-panel}"
    textColor: "{colors.ink}"
    typography: "{typography.title}"
    rounded: "{rounded.md}"
  card-button:
    backgroundColor: "transparent"
    textColor: "{colors.muted}"
    typography: "{typography.label}"
    rounded: "{rounded.default}"
    height: "24px"
  lozenge-active:
    backgroundColor: "{colors.status-active-bg}"
    textColor: "{colors.status-active-fg}"
    typography: "{typography.label}"
    rounded: "{rounded.sm}"
    padding: "0.0625rem 0.4rem"
  nav-row-current:
    backgroundColor: "{colors.current-tint}"
    textColor: "{colors.ink}"
    rounded: "{rounded.default}"
    height: "{spacing.row}"
  label-chip:
    backgroundColor: "transparent"
    textColor: "{colors.muted}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "0 6px"
    height: "20px"
  avatar:
    backgroundColor: "{colors.status-backlog-bg}"
    textColor: "{colors.status-backlog-fg}"
    rounded: "50%"
    size: "24px"
  filter-chip:
    backgroundColor: "{colors.paper-panel}"
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
  dialog:
    backgroundColor: "{colors.paper-panel}"
    textColor: "{colors.ink}"
    rounded: "{rounded.xl}"
    padding: "1.5rem"
    width: "min(36rem, calc(100vw - 2rem))"
---

<!-- Source of truth for values: packages/design-tokens/src/tokens.css (ADR 0133). Rem values resolve against the app's 14px root, so 1rem is 14px (measured). Hex values above are the light theme (`current-tint` is `--accent-subtle` as it looks on the canvas); every colour is a light-dark() pair, dark values in .impeccable/design.json. Behavioural rules stay in docs/06-web-design.md. -->

# Design System: Schoty

<!-- impeccable:design-map -->
Name: Schoty
Colors: primary: signal-blue #0c66e4; neutral: bench-grey #f4f5f7; status: danger #b42318; primary: focus-blue #2f7cf6; neutral: paper-panel #ffffff; neutral: lane #f6f7f9; neutral: ink #1b1f27 (+10 more in the sidecar)
Fonts: -apple-system (page-title, section, title, body, label, caption); ui-monospace (mono)
Type sizes: page-title 1.429rem, section 1.143rem, title 1rem, body 1rem, label 0.857rem, caption 0.786rem, mono 0.786rem
Spacing: 1 0.25rem, 2 0.5rem, 3 0.75rem, 4 1rem, 6 1.5rem, 8 2rem, target 2rem (28px), target-lg 32px, row 32px, target-touch 44px
Radius: sm 4px, default 6px, md 8px, xl 12px, pill 999px
North Star: "The Quiet Workbench"
Rules:
- The One Signal Rule. One accent per screen.
- The Mark, Not Slab Rule. Status colour lives on an icon, a 2px rule or a lozenge.
- The Never Alone Rule. Colour is never the only signal: status carries an icon and a sentence-case name; links inside sentences stay underlined.
- The Tabular Rule. Keys, counts and dates use tabular figures so columns of them line up.
- The Current Item Rule. The current one of a set has an accent edge (`--current-ring`, compact items) or an accent bar at its start (`--current-bar`, rows), never a tint or a weight alone.
- The Nothing Moves Rule. Hover, focus and selection change no size; a page that waits for several reads draws once (ADR 0188).
- The Lift On Touch Rule. A board card at rest has a hairline and a near-invisible 1px shadow; it rises to shadow-1 only when pointed at or focused.
Elevation:
- shadow-1: 0 1px 2px rgb(15 23 42 / .08), 0 0 0 1px rgb(15 23 42 / .06)
- shadow-2: 0 6px 16px rgb(15 23 42 / .12), 0 0 0 1px rgb(15 23 42 / .08)
- shadow-3: 0 16px 40px rgb(15 23 42 / .18), 0 0 0 1px rgb(15 23 42 / .08)
Don't:
- Don't fill a column header, row or panel with status colour.
- Don't use Atlassian, Huly or other third-party trademarks, icons, fonts or assets, or a web font.
- Don't add a second accent hue or a decorative gradient.
- Don't put display type larger than 24px inside the app, or build decorative dashboards before real functionality.
- Don't leave an explanation in a hover-only tooltip on something that takes no focus: use `InfoTip` or say it on screen.
- Don't transition colours, on any control: a theme switch must repaint at once.
- Don't set text under 11px but avatar initials (10px), or use 11px beyond count pills, group captions, tiles, keyboard hints and the calendar's and timeline's own labels. Don't draw a fact in `--faint`: that is for placeholders and counts.
- Don't add a font size, weight, radius, control height or avatar size outside the sets above.
- Don't leave a failed read as an empty list or an endless loader: `LoadFailed`.
- Don't draw a formula or a stored text without its bounds: `drawFormula` with `formulaBudget`, and `RichBoundary` around each text. What it draws is cut at its own box; one of its own line scrolls sideways.
Do:
- Do draw colour, spacing, radius and shadow from `@schoty/design-tokens` directly.
- Do end every project header with its one filled primary action, on every width.
- Do order a view's header as switcher, name, tools, primary, and keep the name and the primary at one place on every tab (ADR 0189).
- Do keep to one filled button a page. A settings page is heading, what it is for, list, form: its create submit is filled where there is one list, the Save where one item is open, none where two lists have a form each. Outside Settings an always-open create form has an outlined submit. Save to view is outlined (ADR 0193).
- Do show what is set up as a table, one row a thing: the name, its facts in words, and one button at the end of the row that opens its editor under it (`.issues.setup`, `.row-editor`). Several may be open, the editor's Save is outlined, and closing asks while something is not saved. Don't leave one open form a thing on the page (ADR 0197).
- Do fill the next step in an editor: Save draft while something is typed, Publish once the saved draft can go live (a workflow's while its preview is open). The other one is outlined.
- Do say a conflict once in a form (`Behind`): the two versions to choose from, or one line, with no error beside it.
- Do draw a view whole: everything in it appears in one frame. A view that is drawn while some of its parts are held back out of sight pops in as much as one whose parts arrive one by one, whatever the layout-shift score says. Keep what was on screen until the next view is ready, or show one loader and then all of it (ADR 0188 §3, §6). Every page of the workspace gets this from `PageLayer`; a page does nothing for it but read with `useQuery`. An effect that measures, scrolls or focuses at the first draw depends on `useOnScreen()`. A part that hangs has one line of its own, which nothing under it moves for (`useLate`).
- Do keep the rows that are there until the ones of another sort, filter or mode can be drawn (`Stays` with `useStands`); the control answers at once.
- Do wait for names with `useLookups`: once, until each lookup answers or fails or 8 seconds have passed, and never back to a skeleton. In issue lists the 8 seconds count once per lookup for as long as the page is there (`names`), not again for each filter, sort or mode. Say what is missing in neutral words and with `NamesMissing`.
- Do write buttons at 28px (`--target`) or 32px (`--target-lg`: view header, New issue, dialog footer), 500. The only exception is a signed-out card's submit, 2.5rem.
- Do end every dialog, confirmation and form in a popover at the right: Cancel, then the action last, in that DOM order (`DialogActions`, or `actions dialog-actions`); Clear or Delete at the left (`apart`). A form on a page keeps its buttons at the left, action first (ADR 0196).
- Do draw a page of issues as the one table (`IssueRows layout="table"`, `data-list="table"`, `SkeletonRows table`): the Issues page, saved lists, My issues, All issues. There is no second display of a list. Lists inside another page keep two-line rows (ADR 0198).
- Do let a value that is changed in place look like the value: a `.cell-value` button as large as its text, its hit area and its fill (hover, open) behind it, nothing at rest and nothing that moves. Give it the popup that property has everywhere (`PropertyPopup`), save on choosing, and say where the row went when the change took it away (`useFieldSave`, `useSaid`). An empty one shows only under the pointer or with focus. Read-only, it is text.
- Do let new lists of issues take part in the arrow keys and J, K, H, L (`listKeys.ts`): real links and buttons, no grid roles, Tab order as it is.
- Do give every row of a list of choices `--row` (32px, 44px on touch).
- Do keep a row's destructive action neutral at rest, red on hover and focus; use `ask({ tone: "primary" })` for a question that destroys nothing.
- Do give a disabled filled button an ink label on a mixed fill, not half opacity.
- Do pass `{ failure: true }` to `announce` for anything that went wrong: it stays until dismissed.
- Do use Create for a form that makes an object and Add for attaching or adding a part.
- Do draw an empty list on a page with `EmptyState` (icon, sentence, one outlined action), and in Settings with one muted line.
- Do size with the 4px grid (`--px`) in new code; the quarter-rem steps are older and stay until a surface is reworked.
- Do keep accessible names, roles and keyboard behaviour when restyling: the Playwright suite drives the UI by them.
- Do use `--control-line` for the edge of anything clickable or editable (3:1 on every surface, ADR 0170) and keep `--line` for frames and separators.
- Do put `--accent-text`, not `--accent`, on an accent tint; give small controls the `--hit` area, tables `TableScroll`, cut text `cut()`.
- Do keep motion to state changes at `--fast` (120ms) with `--ease`, and remove it under `prefers-reduced-motion`.
Components (17): Buttons, Inputs, Board card (signature), Board column, Status lozenge, Navigation, Chips and menus, Primary Button, Secondary Button, Quiet Button, Text Input, Status Lozenge, Board Card, Navigator Row, Filter Chip, Label Chip, Avatar
Full: .impeccable/design-full.md (read a section when you need its detail)

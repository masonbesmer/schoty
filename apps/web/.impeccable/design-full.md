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

# Design System: Schoty

<!-- Source of truth for values: packages/design-tokens/src/tokens.css (ADR 0133). Rem values resolve against the app's 14px root, so 1rem is 14px (measured). Hex values above are the light theme (`current-tint` is `--accent-subtle` as it looks on the canvas); every colour is a light-dark() pair, dark values in .impeccable/design.json. Behavioural rules stay in docs/06-web-design.md. -->

## Overview

**Creative North Star: "The Quiet Workbench"**

Schoty is a bench you sit at all day. The grey bench sits underneath; one sheet of paper lies on it, and the work is written on that sheet. Content (titles, keys, people, dates) is the loudest thing on screen; chrome recedes until a hand reaches for it. Density is a feature: 14px type, 28–32px controls, hairline rows, and nothing drawn for decoration.

Colour is spent on meaning only. One cool-neutral ramp carries every surface and line; one accent, Signal Blue (the account's accent preference, blue by default), marks the primary action, the current place and links. Status colour is a mark (an icon, a 2px rule, a lozenge), never a slab. Shadows are reserved for things that float: a card under the pointer, a menu, a dialog.

It is its own app. It rejects copying Jira's palette or Huly's layout value for value (what v2.1 did, leaving two palettes on one screen), Atlassian or other third-party icons, fonts and assets, decorative dashboards, and oversized display type inside the app.

**Key Characteristics:**
- Grey bench, one paper panel, hairline dividers inside it.
- One accent; status shown by colour plus icon plus text.
- Hierarchy by weight and colour, not boxes: three text steps, weights 400/500/600.
- Empty things draw nothing at rest; they appear on hover or focus, always on touch.
- Motion only for state change, 120ms, none under reduced motion.
- Nothing changes size on hover, focus or selection, and a page that waits for several reads draws once.

## Colors

A cool-neutral ramp with one signal colour; every value is a `light-dark()` pair and the page follows the system scheme unless the account picks one.

### Primary
- **Signal Blue** (#0c66e4 light, #579dff dark): the filled primary button, links, the edge or bar of the current item and its icon, checkbox accents, count pills. Avatars and the workspace tile are neutral. Set per account from `accent.ts`; `--accent-subtle` (10% mix) tints every current item, with `--accent-text` on compact ones and ink on rows.
- **Focus Blue** (#2f7cf6 light, #85b8ff dark): focus rings and the focused input edge only.

### Neutral
- **Bench Grey** (#f4f5f7 light, #111316 dark): the page the top bar and the navigator sit on.
- **Paper Panel** (#ffffff light, #181a1f dark): the one content panel; raised cards (#1f2228 dark) and overlays (#23262d dark) step lighter in dark mode.
- **Lane** (#f6f7f9 light, #15171b dark): board columns and grouped rows inside the panel.
- **Ink / Muted / Faint** (#1b1f27, #575e6b, #626978): primary text; labels, metadata and every fact in a row; placeholders and counts only. All AA on every surface and on a hovered row; on a pressed one faint text steps up to muted.
- **Line** (#e3e5ea) frames and separates regions; **Divider** (7% ink) between rows inside the panel; **Control Line** (#858b97 light, #6c7380 dark; `--input-line` is its older name) on every edge that can be clicked or typed in, 3:1 on every surface (ADR 0170).
- **Notice** (#eef3fd light, #1a2333 dark): informational notices.

### Status
- **Category marks** (`--cat-*`): one colour per status category on icons and the board column's 2px rule, identical in every view; 3:1 on every surface and on a hovered row (`#7d8490` for Backlog and Canceled in light).
- **Label dots** (`--label-0` to `--label-3`, styles.css): four hues by a checksum of the label's name; grey in issue rows.
- **Lozenge pairs** (`--status-*-bg/-fg`): tested for WCAG AA in both themes by `tokens.test.ts`; they match the iOS app and do not change.
- **Danger / Warn / Success** (#b42318, #a54800, #1b6e44): errors and destructive actions, warnings, confirmations.

### Named Rules
**The One Signal Rule.** One accent per screen. A second hue appears only as a status mark or a danger/warn/success message.

**The Mark, Not Slab Rule.** Status colour lives on an icon, a 2px rule or a lozenge. Never fill a column header, row or panel with it.

**The Current Item Rule.** The current one of a set has an edge as well as a tint: `--current-ring` (1px inset accent) around a compact item, `--current-bar` (2px accent at the start) on a row, with ink text at 500. Never a weight change alone (ADR 0187).

**The Never Alone Rule.** Colour is never the only signal: status carries an icon and a sentence-case name; links inside sentences stay underlined.

## Typography

**Body Font:** the system stack (`-apple-system`, `Segoe UI Variable Text`, Roboto, Ubuntu…). **Display Font:** the same stack with `Segoe UI Variable Display`. **Mono:** `ui-monospace`, SFMono-Regular, Cascadia Mono, Consolas. No web fonts: the app depends on nothing a self-hosted install cannot serve.

The root is 14px (`.875rem`), so the seven-step scale (11, 12, 13, 14, 16, 20, 24px) follows the reader's browser text size. Every size is one of the seven, but for avatar initials (10px, `--avatar-initials`) and what is relative to its text (editor headings, code, superscript).

### Hierarchy
- **Page title** (600, 20px, 1.3, -0.011em): one per page.
- **Section** (600, 16px, 1.3): section heads, dialog titles, the project's and the page's name in a view header (`--display`).
- **Issue rows** (ADR 0186, ADR 0189): title 500, 16px; everything else in the row 14px, nothing in Faint.
- **Title** (500, 14px, 1.38): card and row titles; two lines at most on a card.
- **Body** (400, 14px, 1.43): text, fields, menus. Paragraphs cap at 62ch.
- **Label** (500, 12px, tabular figures): keys, dates, counts, lozenges, field labels.
- **Caption** (600, 11px): count pills, group captions, tiles, keyboard hints, the initials of the 28px avatar, the labels of the calendar and the timeline. A board's count pills are 12px.
- **Weights** are 400, 500 and 600; there is no 700.

**The Tabular Rule.** Keys, counts and dates use tabular figures so columns of them line up.

## Layout

All rem values resolve against the 14px root: 1rem = 14px at the default text size (measured in the running app).
- **Shell:** a 3.5rem (49px) top bar and one resizable navigator column (280px default, ADR 0168) on Bench Grey; the content panel inset 0.5rem from the right and bottom, 8px corners. From 651 to 1100px the navigator is a drawer. The scrollbar's room is kept on every page (`scrollbar-gutter: stable`).
- **Page columns:** 72rem for My work, Projects, Search, Inbox, Agents, a run and saved lists (`.page-column`, `data-list="rows"`); 104rem for a project's Issues, Epics and Milestones (`data-list="table"`); 72rem for `/admin`.
- **Content padding:** 1.5rem block, 2.5rem inline (21px, 35px; `.workspace-main`).
- **Spacing:** quarter-rem steps (`--space-1` to `--space-8`: 3.5, 7, 10.5, 14, 21, 28px); rem-based so they scale with text size. The one grid for new code is 4px, written as multiples of `--px` (1rem/14, so 1px at default size), as the board, header, issue view and shared controls are; the files still on quarter-rem steps move over surface by surface.
- **Targets:** `--target` is 2rem (28px) for general buttons and fields under a mouse; view header, New issue and dialog footer controls take `--target-lg` (32px); a row of choices takes `--row` (32px); all are 44px under a coarse pointer. `--hit` (24px, 44px) is the invisible area of anything drawn smaller.
- **Breakpoints:** 650/651px is the phone/desktop split and 1100px ends the navigator drawer. Beside them: 900/901px (automation editor, bulk bar), 45em (the issue view scrolls as a page), 480px, 440px, 30em and 30rem, 24rem and 23rem for single rows that no longer fit; in height 700px (bulk bar), 600px (one-row header, board without a least height), 500px (drawer foot, agenda on touch), 40em and 34rem (short popups and the issue view). A new width query uses 650px. A media query's rem is 16px, not the app's 14px.
- **Container queries** measure the part, not the window, and their rem is 14px: issue lists at 100, 86, 72, 52, 40, 30 and 26rem (116, 102 and 88rem with dates), the issue view at 60rem, a schedule at 64, 52 and 32rem, Settings at 72, 45 and 24rem. Pointer queries (`hover: hover`, `pointer: coarse`) decide hover-only affordances, not width.
- **Measures:** forms cap at 44rem, prose at 62ch, account pages at 52rem, a description at 920px (ADR 0161).

## Elevation & Depth

Borders before shadows, surfaces before fills. Most things sit flat on the panel with a hairline. Three shadow steps, each with a 1px ring so it holds in dark mode.

**Shadow Vocabulary:**
- **shadow-1** (`0 1px 2px rgb(15 23 42 / .08), 0 0 0 1px rgb(15 23 42 / .06)`): a card under the pointer or focus, the auth card.
- **shadow-2** (`0 6px 16px rgb(15 23 42 / .12), 0 0 0 1px rgb(15 23 42 / .08)`): menus, popovers, suggestions, toasts. The ring is their edge: overlays have no border.
- **shadow-3** (`0 16px 40px rgb(15 23 42 / .18), 0 0 0 1px rgb(15 23 42 / .08)`): dialogs, over a 32% ink backdrop.

**The Lift On Touch Rule.** A board card at rest has a hairline and a near-invisible 1px shadow; it rises to shadow-1 only when pointed at or focused.

## Shapes

Gently rounded, never soft: 4px on lozenges, tiles, tooltips and keyboard hints; 6px on buttons, inputs and navigator rows; 8px on cards, menus and the content panel; 12px on dialogs and the sign-in card. Pills (999px) only for chips, labels, switches, progress tracks and count badges; avatars are circles. `--radius-lg` is an older name of `--radius-md`; `--raised`, `--overlay`, `--input-line`, `--rail` and `--bg` are older names too, still used in places and not for new code. Edges are 1px hairlines; `kbd` keeps a 2px bottom edge.

## Components

### Buttons
Filled by default, quiet when they are not the point.
- **Primary** (Signal Blue fill, white text, 6px, 28px tall at `--target`, 32px at `--target-lg` in a view header, the navigator and a dialog's footer, 500 weight): one per page, in a project at the header's right end ("New issue"). In an editor it is the next step: Save draft, then Publish. A signed-out card's submit is 35px (2.5rem), the one exception. `a.button` is the same box.
- **Secondary** (Paper Panel, Control Line edge, Ink text) and **Quiet** (transparent, Muted text, 8px inline padding).
- **States:** hover darkens primary (`brightness(.9)`) and gives secondary/quiet the Pressed fill; disabled is 50% opacity with a not-allowed cursor, but a filled button keeps an ink label on 45% of its fill mixed into the surface; `aria-disabled` (off, still focusable) is 80%; busy says so in its label ("Saving…") and sets `aria-busy`.
- **Danger:** `.danger-fill` only in the confirmation of something that destroys or replaces a credential in use; other questions use the primary button (`ask({ tone: "primary" })`). In a row the action is neutral at rest and red on hover and focus.

### Inputs
- Paper Panel, Control Line edge, 6px, 28px tall at `--target` (level with a button beside them), number and time fields at most 10rem (in a row of fields as wide as their column), placeholder in Faint.
- **Focus:** Focus Blue edge plus a 3px 22% Focus Blue halo. Fields are at least 16px under a coarse pointer.

### Board card (signature)
- Raised surface on a lane: Line edge, 8px corners, status icon, key and then the type icon in the head, title at 14px/500 clamped to two lines, assignee avatar at the right.
- **Card buttons:** 24px ghost buttons in Muted; set values read as text. Empty ones show only their icon, on a mouse only while the card is hovered or focused, in the bottom corner outside the flow so the card keeps its size (a bare card is 69px and has them, with the "…", in its head before the avatar, never over its title; on touch they have a last row and it is 99px), and keep their accessible names and tab order.
- **Focus:** a 2px Focus Blue ring around the whole card when its key link has keyboard focus. Dragging fades it to 45%.

### Board column
- A Lane background, a neutral 40px header with a 2px category rule on top, a category-coloured icon, the name at 13px/600 and a count pill. All lanes are as tall as the tallest. An empty lane shows a dashed "No issues" box.

### Status lozenge
- Sentence case, 12px/500, 4px corners, category pair background and text, with the category icon. A custom workflow colour sets the pair inline.

### Navigation
- **Navigator rows:** 32px, 6px corners, icons centred at 28px and text from 48px; hover fills with Hover; current is the accent tint with ink text at 500, an accent icon and the accent bar. Inbox and Approvals end in an accent-tinted count pill.
- **View switch, modes, settings sections on a phone:** 32px items; current is the accent tint with accent text and the 1px accent edge.
- **View header:** 56px; switcher, name (Section, 600), tools, the "…" menu, primary.

### Chips and menus
- **Filter chip:** pill with a Line edge, edit and remove halves. A saved-view chip uses a dashed edge.
- **Label chip:** 12px Muted text, 6px dot, 4px gap, 1px Line edge, pill, 20px tall (24px where it is pressed). In issue rows without the edge, as many as fit and then "+n".
- **Avatar:** a neutral circle, 20px (cards, sub-issues, chips), 24px (rows, navigator) or 28px (Activity, select popups, issue view); initials 10, 10 and 11px; a person glyph for somebody hidden or deleted.
- **Menu:** Overlay surface, 8px corners, shadow-2, 3.5px (`.25rem`) inner padding, 32px rows in groups with a rule between them, the destructive one last in Danger, keyboard hints right-aligned. It never covers its button.
- **Dialog:** up to 36rem (504px) wide, 12px corners, 1.5rem (21px) padding, shadow-3, a 16px/600 title that stays at the top, 32px footer buttons at the right edge: Cancel, then the action last; what is neither (Clear, Delete) at the left (ADR 0196). Popovers with a form end the same way. Every confirmation focuses Cancel.
- **Toast:** Overlay surface; a confirmation goes after 5 seconds or 60ms a character, a failure has a Danger edge and stays until dismissed.

### Waiting, failing, empty
- **Page:** `PageLoading` or a skeleton with the page's real slots, once, after 150ms from the start of the wait (ADR 0185, ADR 0188). **Part:** `Loading`.
- **Failed:** `LoadFailed` (`inline` in a part): what is missing, why, Try again, which stays with focus while it asks.
- **Names missing:** the list shows after 8 seconds at most, counted once per lookup and not again for a new filter or sort, with neutral words ("Status not loaded"); after a failure `NamesMissing`, one muted line with Try again. A list that is drawn never goes back to its skeleton (`useLookups`).
- **Conflict in a form:** `Behind`, one message. **A text that cannot be drawn:** `RichBoundary` shows its plain words. **A formula** is cut at its own box; a wide one of its own line scrolls sideways.
- **Empty:** `EmptyState` on a page: a tile with the page's icon, one bold sentence, why, one outlined action. In Settings one muted line.

## Do's and Don'ts

### Do:
- **Do** draw colour, spacing, radius and shadow from `@schoty/design-tokens` directly.
- **Do** end every project header with its one filled primary action, on every width.
- **Do** keep accessible names, roles and keyboard behaviour when restyling: the Playwright suite drives the UI by them.
- **Do** use `--control-line` for the edge of anything clickable or editable (3:1 on every surface, ADR 0170) and keep `--line` for frames and separators.
- **Do** keep to one filled button a page, in an editor the next step (ADR 0193), Create for making an object and Add for a part.
- **Do** give the current item an edge or a bar as well as a tint.
- **Do** keep motion to state changes at `--fast` (120ms) with `--ease`, and remove it under `prefers-reduced-motion`.

### Don't:
- **Don't** fill a column header, row or panel with status colour.
- **Don't** use Atlassian, Huly or other third-party trademarks, icons, fonts or assets, or a web font.
- **Don't** add a second accent hue or a decorative gradient.
- **Don't** put display type larger than 24px inside the app, or build decorative dashboards before real functionality.
- **Don't** transition colours, on any control: a theme switch must repaint at once.
- **Don't** draw a fact in Faint, or set text under 11px but avatar initials.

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
  cat-backlog: "#8a909b"
  cat-todo: "#697080"
  cat-active: "#2f6fde"
  cat-done: "#1f8a5b"
  cat-canceled: "#8a909b"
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
    fontSize: "0.875rem"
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
  target-touch: "44px"
components:
  button-primary:
    backgroundColor: "{colors.signal-blue}"
    textColor: "{colors.on-signal}"
    rounded: "{rounded.default}"
    padding: "0.25rem 0.75rem"
    height: "{spacing.target}"
  button-secondary:
    backgroundColor: "{colors.paper-panel}"
    textColor: "{colors.ink}"
    rounded: "{rounded.default}"
    padding: "0.25rem 0.75rem"
    height: "{spacing.target}"
  button-quiet:
    backgroundColor: "transparent"
    textColor: "{colors.muted}"
    rounded: "{rounded.default}"
    padding: "0.25rem 0.5rem"
    height: "{spacing.target}"
  input:
    backgroundColor: "{colors.paper-panel}"
    textColor: "{colors.ink}"
    rounded: "{rounded.default}"
    padding: "0.25rem 0.625rem"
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
    backgroundColor: "{colors.notice}"
    textColor: "{colors.signal-blue}"
    rounded: "{rounded.default}"
    height: "{spacing.target}"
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

<!-- Source of truth for values: packages/design-tokens/src/tokens.css (ADR 0133). Hex values above are the light theme; every colour is a light-dark() pair, dark values in .impeccable/design.json. Behavioural rules stay in docs/06-web-design.md. -->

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

## Colors

A cool-neutral ramp with one signal colour; every value is a `light-dark()` pair and the page follows the system scheme unless the account picks one.

### Primary
- **Signal Blue** (#0c66e4 light, #579dff dark): the filled primary button, links, the current navigator row's text, the workspace badge, checkbox accents. Set per account from `accent.ts`; `--accent-subtle` (10% mix) tints the current view-switch item.
- **Focus Blue** (#2f7cf6 light, #85b8ff dark): focus rings and the focused input edge only.

### Neutral
- **Bench Grey** (#f4f5f7 light, #111316 dark): the page the top bar, rail and navigator sit on.
- **Paper Panel** (#ffffff light, #181a1f dark): the one content panel; raised cards (#1f2228 dark) and overlays (#23262d dark) step lighter in dark mode.
- **Lane** (#f6f7f9 light, #15171b dark): board columns and grouped rows inside the panel.
- **Ink / Muted / Faint** (#1b1f27, #575e6b, #626978): primary text; labels and metadata; placeholders and counts. All AA on every surface and on a hovered row; on a pressed one faint text steps up to muted.
- **Line** (#e3e5ea) frames and separates regions; **Divider** (7% ink) between rows inside the panel; **Control Line** (#858b97; `--input-line` is its older name) on every edge that can be clicked or typed in, 3:1 on every surface (ADR 0170).
- **Notice** (#eef3fd light, #1a2333 dark): the current navigator row and informational notices.

### Status
- **Category marks** (`--cat-*`): one colour per status category on icons and the board column's 2px rule, identical in every view.
- **Lozenge pairs** (`--status-*-bg/-fg`): tested for WCAG AA in both themes by `tokens.test.ts`; they match the iOS app and do not change.
- **Danger / Warn / Success** (#b42318, #a54800, #1b6e44): errors and destructive actions, warnings, confirmations.

### Named Rules
**The One Signal Rule.** One accent per screen. A second hue appears only as a status mark or a danger/warn/success message.

**The Mark, Not Slab Rule.** Status colour lives on an icon, a 2px rule or a lozenge. Never fill a column header, row or panel with it.

**The Never Alone Rule.** Colour is never the only signal: status carries an icon and a sentence-case name; links inside sentences stay underlined.

## Typography

**Body Font:** the system stack (`-apple-system`, `Segoe UI Variable Text`, Roboto, Ubuntu…). **Display Font:** the same stack with `Segoe UI Variable Display`. **Mono:** `ui-monospace`, SFMono-Regular, Cascadia Mono, Consolas. No web fonts: the app depends on nothing a self-hosted install cannot serve.

The root is 14px (`.875rem`), so the seven-step scale (11, 12, 13, 14, 16, 20, 24px) follows the reader's browser text size.

### Hierarchy
- **Page title** (600, 20px, 1.3, -0.011em): one per page.
- **Section** (600, 16px, 1.3): section heads, dialog titles.
- **Title** (500, 14px, 1.38): card and row titles; two lines at most on a card.
- **Body** (400, 14px, 1.43): text, fields, menus. Paragraphs cap at 62ch.
- **Label** (500, 12px, tabular figures): keys, dates, counts, lozenges, field labels.
- **Caption** (600, 11px): count pills, keyboard hints.

**The Tabular Rule.** Keys, counts and dates use tabular figures so columns of them line up.

## Layout

All rem values resolve against the 14px root: 1rem = 14px at the default text size (measured in the running app).
- **Shell:** a 3.5rem (49px) top bar and a 4.25rem (about 60px) rail on Bench Grey; a resizable navigator panel (280px default) beside the rail; the content panel inset 0.5rem from the right and bottom, 8px corners.
- **Content padding:** 1.5rem block, 2.5rem inline (21px, 35px; `.workspace-main`).
- **Spacing:** quarter-rem steps (`--space-1` to `--space-8`: 3.5, 7, 10.5, 14, 21, 28px); rem-based so they scale with text size. Board and header code uses `--px` (1rem/14, so 1px at default size).
- **Targets:** `--target` is 2rem (28px) for general buttons and fields under a mouse; header, navigator and view-switch controls take `max(32px, var(--target))`; everything is 44px under a coarse pointer.
- **Breakpoints:** 650px is the phone/desktop split (search hint hides, layouts stack); 720px for wider stacking; 30rem single-column code lists. Pointer queries (`hover: hover`, `pointer: coarse`) decide hover-only affordances, not width.
- **Measures:** forms cap at 44rem, prose at 62ch, account pages at 52rem.

## Elevation & Depth

Borders before shadows, surfaces before fills. Most things sit flat on the panel with a hairline. Three shadow steps, each with a 1px ring so it holds in dark mode.

**Shadow Vocabulary:**
- **shadow-1** (`0 1px 2px rgb(15 23 42 / .08), 0 0 0 1px rgb(15 23 42 / .06)`): a card under the pointer or focus, the auth card.
- **shadow-2** (`0 6px 16px rgb(15 23 42 / .12), 0 0 0 1px rgb(15 23 42 / .08)`): menus, popovers, suggestions.
- **shadow-3** (`0 16px 40px rgb(15 23 42 / .18), 0 0 0 1px rgb(15 23 42 / .08)`): dialogs, over a 32% ink backdrop.

**The Lift On Touch Rule.** A board card at rest has a hairline and a near-invisible 1px shadow; it rises to shadow-1 only when pointed at or focused.

## Shapes

Gently rounded, never soft: 4px on lozenges, rail buttons and keyboard hints; 6px on buttons, inputs and navigator rows; 8px on cards, menus and the content panel; 12px on dialogs and the sign-in card. Pills (999px) only for filter chips and count badges. Edges are 1px hairlines; `kbd` keeps a 2px bottom edge.

## Components

### Buttons
Filled by default, quiet when they are not the point.
- **Primary** (Signal Blue fill, white text, 6px, 28px tall at `--target`, 32px in a view header, 500 weight): one per header, at its right end ("New issue").
- **Secondary** (Paper Panel, Line edge, Ink text) and **Quiet** (transparent, Muted text, 8px inline padding).
- **States:** hover darkens primary (`brightness(.9)`) and gives secondary/quiet the Pressed fill; disabled is 50% opacity with a not-allowed cursor; busy says so in its label ("Saving…") and sets `aria-busy`.

### Inputs
- Paper Panel, Input Line edge, 6px, 28px tall at `--target`, placeholder in Faint.
- **Focus:** Focus Blue edge plus a 3px 22% Focus Blue halo. Fields are at least 16px under a coarse pointer.

### Board card (signature)
- Raised surface on a lane: Line edge, 8px corners, key and type icon in the head, title at 14px/500 clamped to two lines, assignee avatar at the right.
- **Card buttons:** 24px ghost buttons in Muted; set values read as text. Empty ones show only their icon, on a mouse only while the card is hovered or focused, and keep their accessible names and tab order.
- **Focus:** a 2px Focus Blue ring around the whole card when its key link has keyboard focus. Dragging fades it to 45%.

### Board column
- A Lane background, a neutral 40px header with a 2px category rule on top, a category-coloured icon, the name at 13px/600 and a count pill. An empty lane shows a dashed "No issues" box.

### Status lozenge
- Sentence case, 12px/500, 4px corners, category pair background and text, with the category icon. A custom workflow colour sets the pair inline.

### Navigation
- **Rail:** 36px icon buttons, Muted at rest, Pressed fill when current; Inbox and Approvals carry a 7px Danger dot.
- **Navigator rows:** 32px, 6px corners; hover fills with Hover; current is Notice with Signal Blue text.
- **Tabs:** Muted 500 text with a 2px underline for the current one.
- **View switch:** 32px icon items; current is tinted with Signal Blue at 10%.

### Chips and menus
- **Filter chip:** pill with a Line edge, edit and remove halves. A saved-view chip uses a dashed edge.
- **Menu:** Overlay surface, 8px corners, shadow-2, 4px inner padding, keyboard hints right-aligned.
- **Dialog:** up to 36rem wide, 12px corners, 24px padding, shadow-3. An irreversible confirmation focuses Cancel.

## Do's and Don'ts

### Do:
- **Do** draw colour, spacing, radius and shadow from `@schoty/design-tokens` directly.
- **Do** end every project header with its one filled primary action, on every width.
- **Do** keep accessible names, roles and keyboard behaviour when restyling: the Playwright suite drives the UI by them.
- **Do** use `--control-line` for the edge of anything clickable or editable (3:1 on every surface, ADR 0170) and keep `--line` for frames and separators.
- **Do** keep motion to state changes at `--fast` (120ms) with `--ease`, and remove it under `prefers-reduced-motion`.

### Don't:
- **Don't** fill a column header, row or panel with status colour.
- **Don't** use Atlassian, Huly or other third-party trademarks, icons, fonts or assets, or a web font.
- **Don't** add a second accent hue or a decorative gradient.
- **Don't** put display type larger than 24px inside the app, or build decorative dashboards before real functionality.
- **Don't** transition colours on buttons: a theme switch must repaint at once.

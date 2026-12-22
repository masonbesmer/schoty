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

<!-- Source of truth for values: packages/design-tokens/src/tokens.css (ADR 0133). Hex values above are the light theme; every colour is a light-dark() pair, dark values in .impeccable/design.json. Behavioural rules stay in docs/06-web-design.md. -->

# Design System: Schoty

<!-- impeccable:design-map -->
Name: Schoty
Colors: primary: signal-blue #0c66e4; neutral: bench-grey #f4f5f7; status: danger #b42318; primary: focus-blue #2f7cf6; neutral: paper-panel #ffffff; neutral: lane #f6f7f9; neutral: ink #1b1f27 (+9 more in the sidecar)
Fonts: -apple-system (page-title, section, title, body, label, caption); ui-monospace (mono)
Type sizes: page-title 1.429rem, section 1.143rem, title 1rem, body 0.875rem, label 0.857rem, caption 0.786rem, mono 0.786rem
Spacing: 1 0.25rem, 2 0.5rem, 3 0.75rem, 4 1rem, 6 1.5rem, 8 2rem, target 2rem, target-touch 44px
Radius: sm 4px, default 6px, md 8px, xl 12px, pill 999px
North Star: "The Quiet Workbench"
Rules:
- The One Signal Rule. One accent per screen.
- The Mark, Not Slab Rule. Status colour lives on an icon, a 2px rule or a lozenge.
- The Never Alone Rule. Colour is never the only signal: status carries an icon and a sentence-case name; links inside sentences stay underlined.
- The Tabular Rule. Keys, counts and dates use tabular figures so columns of them line up.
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
- Don't transition colours on buttons: a theme switch must repaint at once.
Do:
- Do draw colour, spacing, radius and shadow from `@schoty/design-tokens` directly.
- Do end every project header with its one filled primary action, on every width.
- Do keep accessible names, roles and keyboard behaviour when restyling: the Playwright suite drives the UI by them.
- Do use `--control-line` for the edge of anything clickable or editable (3:1 on every surface, ADR 0170) and keep `--line` for frames and separators.
- Do put `--accent-text`, not `--accent`, on an accent tint; give small controls the `--hit` area, tables `TableScroll`, cut text `cut()`.
- Do keep motion to state changes at `--fast` (120ms) with `--ease`, and remove it under `prefers-reduced-motion`.
Components (15): Buttons, Inputs, Board card (signature), Board column, Status lozenge, Navigation, Chips and menus, Primary Button, Secondary Button, Quiet Button, Text Input, Status Lozenge, Board Card, Navigator Row, Filter Chip
Full: .impeccable/design-full.md (read a section when you need its detail)

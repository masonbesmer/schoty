# ADR 0072 — Jira-style web and iOS design

- Status — Accepted
- Date — 2026-12-05

## Context

docs/06 described an "Apple-inspired" web interface: warm neutral surfaces, a serif display face, 44px controls everywhere and 8–12px radii. On 2026-12-05 the operator asked: "Redesign webui to look more like Jira please for version 1.1".

## Decision

The web client follows the visual conventions of mainstream issue trackers such as Jira, drawn as Schoty's own design; no Atlassian logos, icons, fonts, illustrations or other assets are used.

- **Palette.** White canvas, cool grey sidebar (`--rail`) and board columns (`--sunken`), navy text, blue accent (`#0c66e4` light, `#579dff` dark). The default "Blue" accent of ADR 0059 moves to that pair; the other accents keep their values and still pass WCAG AA on every new surface (accent.test.ts).
- **Type and density.** System sans-serif stack only, 14px base (`.875rem`, so the reader's browser text size still scales it), sentence-case headings without the serif display face.
- **Controls.** 3px radius, 32px controls for a fine pointer and 44px under `pointer: coarse` (`--target`), so touch targets stay responsive (docs/06). Input borders use `--input-line` for 3:1 non-text contrast.
- **Shell.** White top bar (not sticky: a sticky bar partly hides targets under it, which axe reports as target-size failures and WCAG 2.4.11 forbids for focus); sidebar section headings in small capitals; the current page marked by a tinted background, accent text and a 3px bar. Project pages and boards whose view targets one project (project scope or a top-level project filter) carry a "Projects / project" breadcrumb and the project name as the page title; view tabs and Export share one underlined bar. The issue panel stays at the viewport top and scrolls on its own.
- **Board and lists.** Grey columns with small-capital headings and counts; white raised cards with the issue key at the foot; card actions ("Move…") revealed on hover or keyboard focus for fine pointers and always shown for touch; status as an uppercase lozenge and priority as an arrow glyph plus text and color (never color alone) on cards and in issue tables.
- **Login.** A centered card on the grey rail instead of the two-column band.

Changes are confined to styles.css, accent.ts and small markup additions (lozenge and priority spans, breadcrumb, page title from the view's project, view bar). Accessible names, roles, keyboard paths and test hooks stay as they were.

## Consequences

- Visual regression baselines (login, board, issue panel, both themes) are refreshed.
- Table-cell links get a 24px minimum height so the 14px base keeps WCAG 2.2 target size (axe).
- Accounts that chose the Blue accent see the new blue.

## iOS (operator request 2026-12-05: "Update the iOS app to match the same design style please")

The iOS app takes the same visual language inside native SwiftUI navigation (docs/07 still governs structure, sheets and Duo layouts):

- Asset colors: `AccentColor` and the Blue accent `#0C66E4`/`#579DFF`; `SecondaryText` `#44546F`/`#9FADBC`; `Destructive` `#AE2E24`/`#FD9891`; `Warning` `#A54800`/`#FEA362`. AccentPaletteTests still require 4.5:1 on white, grouped and dark backgrounds.
- `Theme.swift`: board column, card, lozenge and ink colors, `StatusLozenge` and `PriorityLabel` (SF Symbol arrow, name and color).
- Board: grey columns with small-capital headers and counts, raised cards (shadow on the card shape only), 4pt card radius.
- Issue rows (board cards, lists, My work, dashboards): title, status lozenge and priority, then key and due date at the foot. The key stays first in the combined accessibility label.
- Sidebar: project keys as accent chips, as on the web.

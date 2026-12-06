# ADR 0073 — v1.2 icons, issue view and interaction model

- Status — Accepted
- Date — 2026-12-06

## Context

A side-by-side review of Schoty and a self-hosted Huly tracker (docs/evidence/v1.1/ui-comparison-huly.md) found that Schoty's web client lacks several things docs/06 already calls for: icons next to colour for status, filters on boards, in-place editing and quick actions. The operator approved the v1.2 plan (docs/26-v1.2.md) on 2026-12-06 ("Approve as v1.2"). For the issue view, the operator chose the Huly layout ("copy huly approach").

## Decision

- **Icons.** Schoty draws its own small icon set and adds no icon dependency:
  - stroke SVGs on a 16px grid, used as React components
  - they live in `packages/design-tokens`, which also takes over the colour, spacing, radius and elevation tokens from `styles.css`
  - the set covers status categories, priority, the built-in types (Task, Bug, Story, Epic) and the navigation
  - icons are never the only signal: each sits next to text or has an accessible name
  - no icon may copy a trademarked product's icons
  - iOS keeps SF Symbols, mapped to the same meanings
- **Status colour.** Lozenges and board column headers take the workflow status colour, or else a default colour per category (backlog, todo, active, done, canceled), always with the status name and the category icon. Each default must pass a contrast test against its background in both themes.
- **Issue view.**
  - **Opening.** An issue opens as a full view over the content area; the sidebar stays. The split issue panel and its resizer are removed (docs/06 allows "split pane or full route"). `?issue=KEY` stays the deep link.
  - **Layout.** The header shows the breadcrumb `Project › Parent / KEY`, an actions menu, copy link, a properties toggle and close. Properties sit in a right column that can be hidden (remembered per device) and stacks below the description under 650px.
  - **Closing.** Close, Escape or browser back returns to the same list or board with the same scroll position and filters, and focus on the issue just closed.
- **Editing.**
  - Issue properties save one field at a time with `If-Match`. A 412 opens the existing conflict choice for that field, and nothing the user typed is lost.
  - The description keeps unsaved text when a save fails.
  - Status still changes only through valid workflow transitions; the status picker offers only those.
- **Actions menu.**
  - Cards, rows and the issue header get a visible "…" button. Right-click, the context-menu key and Shift+F10 open the same menu.
  - Every action in the menu is also reachable without right-click.
  - The menu supports arrow keys and Escape, and returns focus when it closes.
  - Actions that move an issue to another project or put it in the trash confirm first, with an app-styled dialog instead of `window.confirm()`.
- **Shortcuts.** `C` creates an issue, `G` then a letter navigates, and `?` lists the shortcuts; ⌘K shows each command's shortcut. Shortcuts never fire while focus is in a text field, select or editor.

## Consequences

- Replaces the issue panel part of ADR 0072's "Shell" decision; the rest of ADR 0072 stands.
- The issue-panel visual baselines are replaced by issue-view baselines in both themes.
- `Resizer.tsx` stays for the sidebar only.
- Native `<select>` and date inputs are replaced by app popovers inside the issue view. They remain in admin forms, which are out of scope for v1.2.
- No API, schema or server change for the core items. A title text filter would be a contract change and needs its own ADR (docs/26-v1.2.md, V12-3b).

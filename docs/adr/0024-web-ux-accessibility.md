# ADR 0024 — Web layout, themes, command palette, and accessibility checks

- Status — Accepted
- Date — 2026-12-01

## Preferences

The theme (system, light, or dark), the navigation width, and the issue panel width are stored per device in `localStorage` under `schoty:` keys. They hold no secrets and no server data. Reads and writes tolerate blocked storage, and the defaults apply when storage is unavailable. The theme is applied before the first render to avoid a flash. "Match system" removes the override and follows `prefers-color-scheme`. Both themes use the same color tokens. No state library was added, because docs/06 limits client state to UI preferences and a small hook covers them.

## Layout

The root font size is `100%`, so the reader's browser text size applies. Layout and type use `rem` and `em`. The navigation and issue panel are CSS grid tracks sized by custom properties. Each has a splitter with `role="separator"` that can be dragged with a pointer or focused and moved with the arrow keys (Shift for larger steps), Home, and End. Below 650 px, a Menu button with `aria-expanded` shows or hides the navigation, which closes after navigating. Splitters are hidden on narrow screens, where panes stack.

## Command palette

Ctrl+K or Cmd+K, or the toolbar button, opens a modal combobox with `aria-activedescendant` over a listbox. It lists projects, project trash, boards and views, settings sections (admin sections only for owners and admins), themes, and the account page. Matching commands are listed first, and a full-text search for the typed text is always last. Dialogs focus their `data-autofocus` field after `showModal`, because React's `autoFocus` does not set the attribute that `<dialog>` uses.

## Checks

`e2e/ux.spec.ts` runs `@axe-core/playwright` 4.14.0 with the WCAG 2.0, 2.1, and 2.2 A and AA rules on the login page, the project list, a board, the issue panel, and settings, in both themes. It also checks a board at 390 px. The spec requires zero violations. Further tests cover keyboard-only navigation (palette, Tab to a card, an Alt+Arrow move with its live announcement), splitter operation and persistence, theme persistence, the mobile menu, and 200% text without horizontal scrolling.

Not automated: a screen-reader pass with VoiceOver or NVDA (waived by the operator for this release, 2026-12-02).

## Visual baselines

`e2e/visual.spec.ts` (added 2026-12-02) compares pixel screenshots of the login page, a board, and the issue panel in both themes at 1280×900 against committed baselines in `e2e/visual.spec.ts-snapshots/`. It builds its own fixture project (VIS) with fixed issues and moves, so earlier specs do not change the images. It screenshots the board region and the issue panel rather than the whole page, because the navigation lists projects other specs create. Times are masked by their fixed-width container. Baselines are macOS Chromium (`-darwin`); font rendering differs on Linux, so CI does not run them. Refresh after an intended UI change with `PLAYWRIGHT_ARGS=--update-snapshots make test-e2e` and review the image diff in the commit.

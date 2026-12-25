# ADR 0133 — One design language for the web app

- Status — Accepted 2026-12-18 (operator review)
- Date — 2026-12-16
- Amended by — ADR 0187 (current item, neutral avatars, colours do not transition); ADR 0190 (unset properties of a card
  stand in its corner); ADR 0193 (what a settings page is made of);
  ADR 0198 (arrow keys between cards; Tab order as here)
- Supersedes — the colour values of ADR 0072 (palette) and ADR 0091 (Huly's colours); amends ADR 0084, 0086, 0088, 0089 and 0091 where they fix visual details
- Evidence — `docs/ux-modernization/` (audits, decisions, screenshots list, final report)

## Context

Version 2.1 copied Huly's layout and its colours value for value (ADR 0091) into a second token layer (`css/huly.css`, the
`--h-*` names) beside the ADR 0072 palette in `@schoty/design-tokens`. Both painted the same screens: navy text next to
black text, two accent blues, two grey ramps, 28 font sizes, 27 radii and five shadow recipes. An audit of the rendered
app on 2026-12-16 (`docs/ux-modernization/audit-visual.md`) found the board's filled column headers louder than its cards,
unset card properties ("Milestone") drawn like real values, labels coloured with status colours, sub-issue titles cut to
"Login lo…" while their chips stayed whole, and no create action on a project's board at phone width
(`audit-a11y.md` RSP-01). axe reported no WCAG 2.2 AA violations; the problems were hierarchy, consistency and
discoverability.

Options: (a) keep ADR 0091 and fix defects one by one; (b) replace the component CSS with a library (a new dependency, and
every accessible name the Playwright suite relies on at risk); (c) one semantic token set in `@schoty/design-tokens`, the
`--h-*` names kept as aliases so the layout CSS keeps working, then restyle surface by surface without changing markup
semantics. (c) was chosen.

## Decision

1. **Tokens.** `tokens.css` holds the only palette: surfaces (`--canvas`, `--panel`, `--raised-bg`, `--overlay-bg`,
   `--lane`), three text steps (`--ink`, `--muted`, `--faint`), edges (`--line`, `--divider`, `--input-line`), the accent
   (still the account's accent preference, ADR 0059) with `--accent-subtle`, status category marks (`--cat-*`), a type scale
   (`--text-xs` … `--text-2xl`: 11–24px in rem), radii (4/6/8/12), three shadows and motion timing. The status lozenge pairs
   are unchanged, so the iOS app (which mirrors them) still matches. `--h-*` are aliases of these.
2. **Board.** Columns are lanes on a faint fill, 8px apart; the header is the category icon in its colour, the name and a
   count pill over a 2px rule in the category colour (no filled slab). Cards are raised surfaces with a hairline; the title
   is 14px/500; property buttons are 24px ghost buttons; unset ones (no priority, no milestone) are icon-only, sit at the end
   of the row and, on a mouse, are transparent until the card is hovered or focused (they keep their names and tab order;
   always visible on touch). Hover lifts a card; only keyboard focus draws the accent ring. An empty column says "No
   issues". Every project board's header has "New issue", the default board's included (its new issues start in the
   backlog and the "Created … in …" note offers Move to board, A17-17).
3. **Shell.** One canvas colour behind the top bar and navigator; project names in their own case at 14px/500 with an
   accent-tinted key tile; group labels are small muted captions. The top bar's search has a magnifier and a ⌘K / Ctrl K
   button that opens the command palette.
4. **Controls.** Status lozenges are sentence case at 500 weight. Labels use their own categorical dot colours, not status
   colours (still derived from the name). Every "…" actions button draws the same three-dot icon. Menus, popovers and
   dialogs use the shadow steps and radii above; dialogs have a neutral backdrop. Disabled buttons show `not-allowed`, not a
   busy cursor.
5. **Keyboard.** Ctrl+Enter / ⌘+Enter creates the issue from anywhere in the New issue dialog. A filter chip's popover
   that the app opened returns focus to its chip when it closes.
6. **Settings.** The settings sections are a grouped list (Workspace, Issues, Integrations, Agents & AI, Data and
   backups, Personal) in a left column of the settings page, one scrolling row on narrow screens; section names and
   links are unchanged. A project's Archive, Restore and Delete sit in a "Danger zone" box below Save project. The
   project "…" menu offers Project settings to those who administer the project.
7. **Lists.** Issue rows keep a fixed slot per shown property so columns line up; group headers have no fill and stick
   while the list scrolls. Epics show one progress bar with "n/m"; milestones are one row each with a bar (their dates
   stay ISO, QA A08-10). My work lists only sections that have issues.
8. **Issue view.** Title 24px/600; section headers 14px/600; the description's insert row is drawn at 75% until used.
   Sub-issue titles keep at least 8rem and chips drop whole. On phones the properties panel is drawn after the title and
   description by CSS order (DOM order unchanged). The view never makes the page taller than the window.

Behaviour, routes, accessible names and the API are unchanged except where items 2, 5 and 6 add a control, link or
shortcut, and the properties panel heading, which reads "State history".

## Consequences

- On phones (≤720px) the issue view draws the properties panel before sub-issues and activity, but Tab still follows the
  DOM (title, description, sub-issues, activity, then properties). This is a known WCAG 2.4.3 trade-off, accepted so
  that reading order and the e2e expectations stay the same at every width; moving the panel in the DOM at narrow
  widths is the follow-up.
- The macOS visual-regression baselines (`apps/web/e2e/visual.spec.ts-snapshots`) no longer match and must be refreshed
  on the Mac that owns them (`PLAYWRIGHT_ARGS=--update-snapshots task test-e2e`).
- docs/06-web-design.md is updated where it described the superseded colours and sizes; Huly remains the reference for
  layout where docs/06 still says so.
- iOS: no behaviour change, so nothing is added to docs/IOS-DEBT.md; the iOS app keeps the 2.1 look until the freeze lifts.

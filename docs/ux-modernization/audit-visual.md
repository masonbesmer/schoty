# Visual system and boards/issues audit

Branch `feature/ux-modernization`, 2026-12-16. Audit only: nothing in `apps/web` was changed.
Stack: local fixture workspace (Atlas Platform ATL, 96 issues). Screens at 1440×900 unless named.

Evidence paths: `B/` = `.build/shots/baseline/`, `A/` = `.build/shots/audit-visual/` (captured by
`apps/web/.build/audit-visual.mjs`; computed-style probes by `apps/web/.build/audit-probe.mjs`).
"Observed" means seen in a screenshot or measured in the DOM. "Code" means read in the CSS. "Hypothesis" means not seen on screen.

Severity: **S1** misleads or hides information · **S2** slows the user or makes the UI feel incoherent · **S3** polish.
Kind: **Defect** (wrong whatever your taste) or **Taste** (a design choice that needs a decision). Complexity: S/M/L.
Where a fix changes a visual detail that `docs/06-web-design.md` prescribes ("Huly's …"), it needs a DECISIONS.md entry and an ADR. The fix must not change behaviour or accessible names.

---

## Part 1: Findings

### A. Visual system (VIS)

**VIS-01 · Two token systems give two palettes on one screen** · global · S2 · Defect · L · risk M
- Problem: `tokens.css` (Atlassian navy-grey: `--ink #172b4d`, `--line #dcdfe4`, blue `--accent #0c66e4`) and `huly.css`
  (neutral black-alpha: `--h-caption #000`, `--h-content rgb(0 0 0/.8)`, `--h-link-button #e5e5e7`, `--h-accent-text #3566e2`)
  both paint the same screens. Board card titles are pure black, list titles navy, and the sidebar mixes the two. `--h-*` is used
  80× in board.css, 29× in subissues.css and 23× in navigator.css. styles.css uses 0 `--h-*` but 155 base tokens.
  There are two accent blues (#0c66e4 / #3566e2).
- Evidence: observed in `B/board-d1440-light.png` (black card text beside navy sidebar text) and `B/issues-d1440-light.png`.
  Code: `css/huly.css` vs `packages/design-tokens/src/tokens.css`.
- Journey: every page. The product reads as two apps stitched together.
- Fix: keep one set of semantic tokens in design-tokens: `--fg-1/2/3`, `--bg-canvas/surface/raised/sunken`,
  `--border-subtle/default/strong`, `--fill-hover/pressed`, `--accent*`. Turn each `--h-*` into an alias of one of them
  (`--h-caption: var(--fg-1)`), then replace the aliases one file at a time and delete `huly.css` last. Use one neutral ramp:
  cool grey, slightly blue, matching the accent.
- Risk: tokens.test.ts contrast pairs and the darwin visual baselines change. The ADR 0091 values are superseded.

**VIS-02 · Dark theme has four different "dark" surfaces** · global · S2 · Defect · M · risk M
- Problem: top bar and rail (~#0e0f10/#1a1e21), content panel `--panel #22272b`, `--h-panel #161719`. Board column heads fade
  to #161719 (`board.css:96` gradient) over a #22272b panel. List group headers are near-black bars, heavier than the rows.
  The dialog backdrop is navy `rgb(9 30 66/.54)` (`styles.css:210`) in dark too, which tints the page blue.
- Evidence: observed in `B/board-d1440-dark.png` (header slabs end in a darker band), `A/issues-dark.png` (black group bars),
  `A/epics-dark.png` and `A/new-issue-dark.png` (blue-cast overlay).
- Fix: dark ramp from VIS-01 (canvas #141619 → surface #1b1e22 → raised #23272c → overlay #2a2f35). Drop the gradient.
  Use the backdrop `light-dark(rgb(15 23 42/.45), rgb(0 0 0/.6))`.

**VIS-03 · No type scale** · global · S2 · Defect · M · risk M
- Problem: 28 distinct `font-size` declarations in rem, em and `calc(n*--px)`: 9, 10, 11, 12, 13, 14, 16, 20 px, plus .857rem,
  .85rem, .8125rem, .78rem, .75rem, .7rem and .929rem. Weights in use are 400/500/600/700 plus stray 620 and 650.
  Page titles disagree: view header h1 16px/700 (probe), My work h1 24px/500, issue title 20px/400, Labels 16px/700.
  On the board the card title (13px/400) is the same size as the property chips (13px/400, probe), so the title does not stand out.
- Evidence: code (grep of styles.css and css/*.css). Observed in `B/home-d1440-light.png` and `B/issue-d1440-light.png`.
- Fix: tokens `--text-11/12/13/14/16/20/24` with paired line-heights, and weights 400/500/600 only. Roles: page title 20/600,
  section 14/600, body 13–14/400, meta 12/400, micro 11/500. Replace literals with codemods file by file.

**VIS-04 · No radius or spacing system in practice** · global · S3 · Defect · S · risk L
- Problem: 27 distinct `border-radius` values (3px `--radius`, 4px, calc 4/6/8/10/16/24, 6px, 8px, 16px, 20%, 50%, 999px, and
  several asymmetric ones). Buttons run 3–6px and chips 4/6/24/999px. Dialogs use 3px while the chips inside them use 6px.
  Spacing mixes `--space-*` rem with `calc(n*--px)` Huly pixels.
- Fix: `--radius-xs 4 / sm 6 / md 8 / lg 12 / full`. Controls and chips get 6, cards 8, popovers and dialogs 10–12, avatars full.
  Use one 4px spacing step for everything.

**VIS-05 · `button` is a filled-accent button by default; disabled shows a busy cursor** · global · S2 · Defect · M · risk H
- Problem: `styles.css:20` styles every `<button>` as a filled accent button. Every other button has to reset it, which produced
  20+ bespoke button classes (see inventory). `button:disabled { cursor: wait }` (`styles.css:24`) shows a busy cursor on
  plain disabled buttons, such as "Add label" before you type.
  Hover is `filter: brightness(.9)`, which muddies tinted buttons.
- Evidence: observed in `A/labels.png` (washed-out disabled "Add label"). Code as cited.
- Fix: give `button` a neutral reset, then add `.btn` with variants `--primary/--secondary/--ghost/--danger` and sizes `--sm 24 / --md 32`.
  Disabled gets `cursor: not-allowed; opacity:.5`, and hover uses token fills instead of a filter. Migrate surface by surface,
  keeping names and roles.

**VIS-06 · Primary actions are inconsistent** · shell, headers, dialogs · S2 · Defect · S · risk L
- Problem: New issue appears as a split button in the navigator (32px, radius 4/0), as a solid button in the Issues header, and
  not at all in the Board header. "Create issue" is grey when disabled and looks like a secondary button. "New milestone" is a
  grey secondary button. Board has two "…" menus (next to the title, far right). Issues has one.
- Evidence: observed in `B/board-d1440-light.png` vs `B/issues-d1440-light.png`, `B/new-issue-d1440-light.png` and `B/milestones-d1440-light.png`.
- Fix: one primary per page header, top right ("New issue" on Board, Issues and Epics; "New milestone" on Milestones).
  A disabled primary keeps the accent hue at 45% opacity.

**VIS-07 · Labels are drawn four ways, and their colours reuse status colours** · board, list, sub-issues, labels · S1 · Defect · M · risk M
- Problem:
  - Board `.card-label`: square, bordered, grey fill, tone dot.
  - List `.label-chip`: outline only, no dot, 12px.
  - Sub-issues `.subissue-pill.subissue-label`: 24px-radius filled pill with an always-grey dot.
  - Labels page: board style.
  - Colour is a hash of the name into four tones taken from status tokens (`select-popup.css:34-40`: done-green, active-blue,
    warn). So "ux" gets a "done" green, "bug" gets an "in progress" blue, and 4 of 8 labels share one grey.
- Evidence: observed in `B/board-d1440-light.png`, `B/issues-d1440-light.png`, `B/issue-d1440-light.png` and `A/labels.png`.
- Fix: one `.tag` component (22px, radius 6, subtle tinted fill and 8px dot), used everywhere through one React component.
  A categorical label palette of 10 hues, separate from status colours. Label colour stays hash-derived (no schema change)
  but draws from that palette.

**VIS-08 · Status is drawn three ways** · home, lists, epics · S2 · Defect · S · risk L
- Problem: icon only (board, lists); UPPERCASE 12px/700 Atlassian lozenges on My work (`.lozenge`, `styles.css:168`);
  muted plain text on Epics ("To do"). The board column heads add a fourth treatment.
- Evidence: observed in `B/home-d1440-light.png` and `B/epics-d1440-light.png`.
- Fix: one status token = coloured category icon + sentence-case 13px text. Retire the uppercase lozenge, or make it
  sentence case at 500 weight with a tinted fill.

**VIS-09 · Priority glyphs are inconsistent and noisy** · cards, popups · S3 · Defect · S · risk L
- Problem: cards show the priority in a 28px bordered grey box. "No priority" is drawn as a "···" box on every card.
  High and urgent are red, medium orange. The priority popup draws the same glyphs in monochrome.
- Evidence: observed in `B/board-d1440-light.png` and `A/new-issue-priority.png`.
- Fix: a borderless 16px glyph with no box. Hide "No priority" on cards; the button stays reachable on hover and focus with the
  same name. Use the same colours in the popup.

**VIS-10 · Dates in six formats** · all · S2 · Defect · S–M · risk M (e2e text assertions)
- Problem: "Due Jan 20, 2027", "Dec 18", "2026-12-30" (milestones), "12/16/2026, 5:01:41 PM" (Updated),
  "at 12/16, 5:01 PM" (activity), "less than a minute" / "4 minutes" (state history).
- Evidence: observed in `B/board-d1440-light.png`, `B/milestones-d1440-light.png` and `A/issue-atl10-scrolled.png`.
- Fix: one formatter. Under 7 days: relative ("2h ago"). This year: "Dec 16". Other years: "Dec 16, 2027". The exact time goes in `title`/tooltip.

**VIS-11 · Elevation recipes multiply** · popovers, dialogs · S3 · Defect · S · risk L
- Problem: at least five shadow recipes: `--overlay`; `--h-popup-shadow`; the select popover `8 12 16 4 --h-popover-shadow`;
  `0 8px 24px rgb(0 0 0/.14)`; and `0 0 8px rgb(0 0 0/.2)`. Popover borders vary (none, 1px `--h-popup-divider`).
- Fix: `--shadow-1` (cards on drag), `--shadow-2` (popover/menu), `--shadow-3` (dialog), all with a 1px `--border-subtle`.

**VIS-12 · Card hover looks like focus or selection** · board · S2 · Defect · S · risk L
- Problem: `.card:is(:hover,:focus-within)` draws a 1px accent ring (`board.css:117`), so plain hover looks the same as keyboard
  focus or a selected card. Focus-visible adds a second 2px ring.
- Evidence: observed in `A/card-hover.png` and `A/board-drag.png`.
- Fix: hover = `--border-default` + `--shadow-1`. The accent ring only for `:focus-visible`/selected.

**VIS-13 · Navigator styling fights itself** · navigator · S3 · Taste (code hygiene is Defect) · S · risk L
- Problem: project names are UPPERCASE 12px/500 tertiary text, weaker than the "Board/Issues" rows beneath them. "YOUR PROJECTS"
  and expanded projects sit on a permanent pill fill (`--h-pill`), so they look selected. navigator.css declares the same
  selectors twice (lines 8 and 85, 48 and 93): the legacy rule first, then a Huly override.
- Evidence: observed in `B/home-d1440-light.png`. Code as cited.
- Fix: sentence-case project names at 13px/500 with a coloured project avatar. The group label is 11px/600 muted, with a fill on
  hover only. Merge the duplicate rules.

**VIS-14 · Top bar search is a bare form field** · shell · S3 · Taste · S · risk L
- Problem: a 1px `--input-line` (#8590a2) box with no icon or ⌘K hint. It is the strongest outline on the page.
- Fix: a sunken fill, a magnifier icon, a `⌘K` kbd hint, no border until focus, and a 32px height.

**VIS-15 · Global class collisions** · styles.css · S3 · Defect · S · risk L
- Problem: `.chip` is defined twice: `styles.css:316` (calendar: notice fill, `cursor: grab`) and `:432` (filter chips). So filter
  chips inherit the grab cursor and padding. `.chips` (224/430) and `.dialog` (209/238) are also defined twice.
- Evidence: code; the visible effect is a hypothesis (the grab cursor on the filter chip `li` padding).
- Fix: rename the calendar chip to `.day-chip` and merge the duplicates.

**VIS-16 · Too many tiny monochrome icons in a row** · cards, rows · S3 · Taste · S · risk L
- Problem: card heads and rows stack status icon, type icon, key, parent and an avatar placeholder: five 12–16px items of the same
  grey weight. The type icon for the default type (Task) adds noise.
- Fix: hide the default type icon. Colour status icons by category (done/active). Hide the unassigned avatar placeholder at rest.

### B. Boards and issues (BRD)

**BRD-01 · Cards are tall and fixed-height; about 4.5 cards per column at 900px** · board · S2 · Taste→Defect for density · M · risk M
- Problem: every card measured 143px (probe, first 12 cards), including one-line titles. Causes: 28px bordered property buttons
  that wrap onto two rows (priority + milestone, then due), 24px bordered labels, 12/16px paddings, and a 16px gap above the footer.
- Evidence: observed in `B/board-d1440-light.png` and `B/board-d1920-light.png`. Probe output is in the report.
- Fix (compact card, ≤96px typical):
  - Head row: key · parent · avatar.
  - Title: 14px/500, two lines.
  - One meta row of 22px ghost properties (no border or fill at rest, fill on hover): priority glyph, milestone, due.
  - Labels inline as `.tag`.
  - Accessible names stay. Consider a "Compact/Comfortable" density token rather than a setting.

**BRD-02 · Placeholder chips ("Milestone", empty dates) read as data** · board · S1 · Defect · S · risk M
- Problem: an issue without a milestone shows a grey "Milestone" chip that looks the same as "Release 1.0" except for slightly
  lighter text (`.card-button.empty` only dims the colour). Scanning the column, you cannot tell which cards have a milestone.
- Evidence: observed in `B/board-d1440-light.png` (ATL-11, ATL-15, ATL-18, ATL-23 show "Milestone").
- Fix: don't draw empty properties at rest. Reveal icon-only "add" buttons on card hover and focus (same names, so behaviour and
  e2e are kept), or move them into the card's "…" menu if docs/06 allows. Spec revision required if docs/06 prescribes Huly's
  always-visible empty buttons.

**BRD-03 · Chips vanish when you hover a card** · board · S2 · Defect · S · risk L
- Problem: card hover fill `--h-card-hover #e8e8e9` ≈ chip fill `--h-link-button #e5e5e7`, so chip edges disappear just when you
  point at them.
- Evidence: observed in `A/card-hover.png`.
- Fix: follows from BRD-01 (ghost chips) or VIS-12 (hover = border, not fill).

**BRD-04 · Column header slabs are the loudest element** · board · S2 · Taste · S · risk M (spec)
- Problem: 40px fully filled headers (slate #d8dbe1, blue #d1dfee, olive #dbe4c7, grey). The olive "Done" clashes with the blue
  accent, and the slabs outweigh the cards. The count is plain text glued to the name.
- Evidence: observed in `B/board-d1440-light.png` and `B/board-d1440-dark.png`.
- Fix: a transparent 36px header with the category-coloured status icon, 13px/600 name, a muted count pill, and a 2px top rule in
  the category colour. The column body gets a faint `--bg-sunken` lane so columns read as lanes. Needs an ADR (supersedes ADR 0091/0096 colours).

**BRD-05 · Column widths are fixed; overflow has no cue** · board · S2 · Defect · M · risk L
- Problem: columns are fixed at 320px. At 1440 with the navigator open, Canceled is cut mid-card with no fade or shadow showing more
  content to the right. At 1920 about 260px stays empty on the right.
- Evidence: observed in `B/board-d1440-light.png`, `A/board-scrolled-right.png` and `B/board-d1920-light.png`.
- Fix: `.column { flex: 1 0 272px; max-inline-size: 360px }`, plus an inline-end edge mask (`mask-image` linear gradient), shown
  only while `scrollLeft < max` (one class toggled on scroll). Visual only.

**BRD-06 · Board hides the backlog with no hint** · board · S2 · Defect (discoverability) · S · risk L
- Problem: the default board leaves out Backlog (by design, `Board.tsx:480`), but nothing on the board says 26 issues are there.
- Evidence: observed in `B/board-d1440-light.png` (columns start at To do 25).
- Fix: a muted "Backlog · 26 →" link at the start of the filter row, linking to the existing Issues `mode=backlog`. This is a new
  element, so it goes to the UX audit for a behaviour decision.

**BRD-07 · Drag feedback is minimal** · board · S2 · Defect · M · risk L
- Problem: the only drag styling is `.column.drop { outline: 2px dashed var(--focus) }` (`styles.css:131`). There is no
  source-card placeholder or dimming and no insertion line; the browser's native ghost image is used.
- Evidence: code. Hypothesis for what you see: a Playwright mouse drag doesn't start native HTML5 DnD, so `A/board-drag.png`
  shows only the hover ring.
- Fix: `.card[data-dragging] { opacity:.4 }`; drop lane gets `background: var(--accent-subtle)` and an inset accent border; a 2px
  accent insertion bar between cards (small TSX change to set its position); `--shadow-1` on the drag image where custom.

**BRD-08 · The card title is not the strongest text on the card** · board · S2 · Defect · S · risk L
- Problem: the title is 13px/400 black. Chips are 13px/400 at 80% opacity, in boxes that draw the eye. The key and parent are 12px.
- Evidence: probe and `B/board-d1440-light.png`.
- Fix: title 14px/500 `--fg-1`; key 12px tabular `--fg-3`; parent 12px `--fg-3`.

**BRD-09 · List rows don't align; group headers are heavy** · issues list · S2 · Defect · S · risk L
- Problem: labels, "Blocked" and the "2/11" sub-count float right after the title, so nothing lines up in a column. Labels are
  colourless outlines. Unprioritised rows leave a hole before the key. Group headers are 28px grey `--sunken` bars across the
  whole width with 13px bold text, heavier than the content. On dark they turn black (VIS-02).
- Evidence: observed in `B/issues-d1440-light.png`, `A/all-issues-table.png` and `A/issues-dark.png`.
- Fix: grid row `[prio 20][key 64][status 20][type 16][title 1fr][meta auto][due 88][avatar 24]`. Labels as `.tag`. Group header:
  no fill, sticky, 12px/600 with coloured status icon and a muted count, plus a bottom border. The "+" appears on hover.

**BRD-10 · Sub-issue titles are cut while chips are not** · issue view · S1 · Defect · S · risk L
- Problem: `.subissue-props { flex: none; max-inline-size: 45% }` (`subissues.css:55`) lets the chips win, so titles shrink to
  "Login lo…" and "Billing b…" while the chips clip mid-word ("Dec 1", "Jan 2,"). Each row also ends with an unlabelled "Dec 16"
  (modified date) that is the same on every row. A "No grouping 11" header shows when grouping is off.
- Evidence: observed in `B/issue-d1440-light.png` and `A/issue-atl5-scrolled.png`.
- Fix: title `flex: 1 1 14rem; min-width: 12rem`. Props `flex: 0 1 auto` with chips dropping by priority (labels first) through a
  container query. Hide the modified date unless sorted by it. No group header when grouping = none.

**BRD-11 · Issue view hierarchy and chrome** · issue view · S2 · Taste/Defect · S · risk L
- Problem: title 20px/400 (lighter than page titles elsewhere). About 50px of dead space between title and description. The
  description's editor toolbar (attach/table/@/emoji/insert) shows all the time, so it reads as a second composer and duplicates
  the comment composer below. "State History:" has a colon and uses a different style from the other sections.
- Evidence: observed in `B/issue-child-d1440-light.png` and `A/issue-atl10.png`.
- Fix: title 24px/600. Show the toolbar only while the description has focus (`:focus-within`). Use 24px rhythm between blocks.
  Section headers in the side panel at 12px/600 `--fg-3`, no colon.

**BRD-12 · Activity avatar and timestamps out of scale** · issue view · S3 · Defect · S · risk L
- Problem: the activity author avatar is a 40px light-blue rounded square (`.entry-avatar`) against 20–24px avatars elsewhere.
  Shows "You at 12/16, 5:01 PM". The "All" filter is a grey square button.
- Fix: 24px avatar with the shared `.avatar` component, a relative time (VIS-10), and a ghost "All activity ▾" button.

**BRD-13 · New issue dialog layout** · new issue · S2 · Defect · S · risk L
- Problem: the 36px bordered property buttons wrap, leaving "Set parent issue…" alone on a second row. The dialog radius is 3px
  while its chips use 6px. Disabled "Create issue" looks secondary (VIS-06). The attach icon sits alone at bottom left.
- Evidence: observed in `B/new-issue-d1440-light.png` and `A/new-issue-priority.png`.
- Fix: 28px ghost chips in one row (overflowing into a "+" more), dialog radius 12, a footer with attach + "Create more" on the
  left and the primary on the right.

**BRD-14 · Epics list encodes progress three times** · epics · S3 · Taste · S · risk L
- Problem: each row has a ring icon + "2/11" chip, a 96px bar, and muted status text. Epics with no children show a "0" chip and an
  empty bar. There are no column headers.
- Evidence: observed in `B/epics-d1440-light.png`.
- Fix: one bar + "2/11 · 18%". Show "No issues" in `--fg-3` when there are none. Status as icon+text (VIS-08).

**BRD-15 · Milestones page is unstyled stacked text** · milestones · S2 · Defect · M · risk M
- Problem:
  - The ISO due date "2026-12-30" sits inline with the title.
  - Actions are always visible as mixed text links: blue "Issues", ink "Release notes", truncated "Release…", ink "Edit", red "Delete".
  - The 140px bar ignores the page width.
  - A stray divider sits above the first item, and there's a lot of empty vertical space.
- Evidence: observed in `B/milestones-d1440-light.png`.
- Fix: a row or card per milestone: name (14/600), due (formatted, `--danger` when overdue), a flexible progress bar with "3/18",
  and counts. Actions become ghost buttons that keep the same accessible names and order, so e2e is unaffected. "Release" is the
  only emphasised one and "Delete" sits last with a danger hover.

**BRD-16 · Filter and view-option popovers mix control styles** · board, issues · S3 · Defect · S · risk L
- Problem: the Filter menu is a plain bold text list with no field icons. View options uses native `<select>`s (OS chrome, blue
  focus border), unlike the custom select popups elsewhere. "Save as view…" is a full-width grey button followed by 12px help text.
- Evidence: observed in `A/filter-popover.png`, `A/board-view-options.png` and `A/issues-view-options.png`.
- Fix: reuse the property icons in the filter menu at 13px/400. Style the selects (`appearance:none`, chevron background, 28px,
  radius 6) so they match the select popups. "Save as view…" becomes a ghost button with a leading icon.

**BRD-17 · Header controls are four unlabeled icon squares** · project header · S3 · Taste · S · risk L
- Problem: List/Board switch, Sort and View options are four identical 32px icon buttons. The page name "Board" is in accent
  blue beside a black project name with a "…" in between.
- Evidence: observed in `B/board-d1440-light.png`.
- Fix: a segmented "List | Board" control with text labels at ≥1024px. Breadcrumb as `Atlas Platform / Board` in fg-1/fg-2.
  The project "…" moves after the name with the same accessible name.

**BRD-18 · Document is 27px taller than the viewport on the issue view** · shell · S3 · Defect · S · risk L
- Problem: `document.scrollingElement.scrollHeight` = 927 at a 900px viewport (probe). An over-scroll from the issue pane scrolls
  the whole page, so the top bar slides 27px off-screen and a blank band appears at the bottom.
- Evidence: observed in `A/issue-atl5-scrolled.png`.
- Fix: shell `block-size: 100dvh; overflow: hidden` (the main areas already scroll) and `overscroll-behavior: contain` on `.issue-main`.
  The cause is a hypothesis: the content card's top/bottom margin plus 100dvh.

---

## Part 2: Component inventory

File paths are relative to `apps/web/src/`. "→" gives the proposed consolidated component.

| Component | Class / selector | File:line | Variants found | Consolidation note |
|---|---|---|---|---|
| Button (base) | `button` | styles.css:20 | filled accent; `:disabled` wait cursor; hover via `filter` | → neutral reset + `.btn` (VIS-05) |
| Button secondary/ghost | `.secondary`, `.quiet` | styles.css:25-26 | hover fill `--pressed` | → `.btn--secondary`, `.btn--ghost` |
| Link-styled button | `button.link`, `a.button` | styles.css:263, 394 | link text; filled CTA (620 weight) | → `.btn--link`, `.btn--primary` |
| Overflow "…" | `.menu-button` | styles.css:144; board.css:180; issue-chrome.css:11; issue-view.css:26 | 700-weight text "…", 4 sizes | → `.btn--icon` with dots icon |
| Icon button | `.icon-button` | activity.css:19; issue-chrome.css:11 | 32px ghost | → `.btn--icon` |
| Header icon button | `.head-button`, `.project-menu` | board.css:30-36; navigator.css:57/103 | 32px `--h-secondary-bg` bordered | → `.btn--icon.btn--secondary` |
| Filter add | `.filter-bar .filter-add` | board.css:41 | 32px bordered `--h-button` | → `.btn--secondary.btn--sm` |
| Card property button | `.card-button` (+`.icon-only`, `.empty`, `.read-only`) | board.css:147-156 | 28px bordered `--h-link-button` | → ghost property chip `.prop-chip` |
| Sub-issue pill | `.subissue-pill`, `.subissue-label` | subissues.css:56-60 | 28px pill (radius 24) | → `.prop-chip` / `.tag` |
| Sub-issue tool | `.subissues-tool` | subissues.css:14 | 32px tertiary | → `.btn--icon` |
| Navigator rail button | `.rail-button`, `.account-button` | navigator.css:8/85, styles.css:157 | 36px; declared twice | keep, merge duplicates |
| Split primary | `.new-issue`, `.new-issue-more` | navigator.css:26-33 | radius 4/0 split | → `.btn--primary` + `.btn-group` |
| Group toggles | `.group-toggle`, `.subissue-group-toggle`, `.subissues-toggle`, `.nav-group-toggle`, `.nav-project-head`, `.clamp-toggle` | styles.css:504; subissues.css:7/31; navigator.css:48/93; activity.css:58 | 6 disclosure styles | → `.disclosure` |
| Format/editor buttons | `.format-button`, `.insert-button`, `.emoji-grid button` | styles.css:467; insert-row.css:4/9 | pressed state | → `.btn--icon.btn--sm` |
| New-issue dialog buttons | `.new-issue-close/-attach/-create`, `.new-issue .prop-value` | new-issue.css:35-78 | 36px bordered props | → `.btn`, `.prop-chip` |
| Date picker buttons | `.due-close`, `.due-arrows button`, `.due-grid button`, `.date-grid button`, `.day` | select-popup.css:50-74; styles.css:195-203, 311 | two calendar implementations | → one `.calendar` |
| Choice buttons | `.choices button` (`aria-pressed`) | styles.css:195-196 | toggle chips | → `.segmented` or `.chip--toggle` |
| Segmented control | `.mode-switch`, `.view-switch`, `.view-head .mode-switch` | styles.css:541-546; board.css:21-27, 46-50 | 2 + 1 override | → `.segmented` |
| Switch | `.card-props input[role=switch]` | board.css:58-65 | only instance | → `.switch` token-driven |
| Label chip | `.label-chip`, `.card-label`, `.labels-list .card-label`, `.subissue-label` | styles.css:165; board.css:160-163, 209; subissues.css:60 | 4 (VIS-07) | → `.tag` + label palette |
| Status lozenge | `.lozenge`, `.status-*` | styles.css:168-176 | uppercase 700 | → `.status` (icon + text) |
| Status icon | `.row-status.status-*`, `.status-icon`, `.select-icon` | board.css:121-125; issue-chrome.css:36 | coloured on board only | → `.status-icon` with category colour everywhere |
| Badge / count | `.badge`, `.badge.warn`, `.rail .badge`, `.column-head .count`, `.subissue-group-count`, `.group-toggle .count` | styles.css:260, 287; navigator.css:15; board.css:105; subissues.css:38; styles.css:507 | 6 | → `.count` (muted) + `.badge` (alert) |
| Filter chip | `.chip`, `.chip-edit`, `.chip-remove` | styles.css:432-434 | pill; collides with `.chip`@316 | rename calendar chip; → `.chip--filter` |
| Calendar chip | `.chip`, `.chips-day` | styles.css:314-319 | notice fill, grab cursor | → `.day-chip` |
| Progress | `.epic-progress`, milestone bar, `.stage*` | board.css:229-231; Milestones.tsx | ring+count chip; bars | → `.progress` (bar + label) |
| Avatar | `.avatar`, `.select-avatar`, `.entry-avatar`, `.avatar-dot`, `.subissue-unassigned` | styles.css:162, 283; select-popup.css:32; activity.css:26; subissues.css:67 | circle 24; square 20%; 40px tone square | → `.avatar` sizes 16/20/24/32, one shape |
| Dot | `.select-dot` (`data-tone` 1-3) | select-popup.css:34-40 | status-token tones | → label palette (VIS-07) |
| Menu | `.menu`, `[role^=menuitem]` | styles.css:147-155; activity.css:62; issue-chrome.css:15 | radio/checkbox ticks | keep as base `.menu` |
| Popover | `.popover`, `.popover.head-pop(.wide)`, `.popover.mention-suggest` | styles.css:435; board.css:53-55; editor.css:25 | padding 12, `--overlay` | → `.popover` + `--shadow-2` |
| Select popup | `.popover.select-pop`, `.select-popup(.wide)`, `.status-popup`, `.due-popup` | select-popup.css:6-72; issue-view.css:97-100 | Huly shadow recipe | merge shadow and radius with `.popover` |
| Palette | `.palette [role=listbox/option]` | styles.css:250-253 | inset accent bar selection | → same option style as `.select-list` |
| Dialog | `.dialog` (×2), `.dialog.new-issue`, `.dialog-head`, `::backdrop` | styles.css:182-183, 209-210, 238; new-issue.css:4 | 3px radius, navy backdrop | → `.dialog` radius 12, `--shadow-3`, neutral backdrop |
| Tooltip | `.tooltip[popover]` | tooltip.css:3 | Huly bubble | keep; tokenise colours |
| Inputs | `input/select/textarea`, `.select-search input`, `.title-input`, `.new-issue-title`, `.due-input`, `.view-options select` | styles.css:33; select-popup.css:14/53; issue-view.css:50; new-issue.css:44; board.css:203 | native select ×1 style, borderless ×4 | → `.input`, `.select` (styled native) |
| Card | `.board .card`, `.parent-card`, `.auth-card` | board.css:108; issue-view.css:46; styles.css:58 | faint fill vs panel | → `.card` surface token |
| List row | `.issue-row`, `.subissue-row`, epics/milestones rows, `table.runs/events` | styles.css:511; subissues.css:43; styles.css:294 | 38/44px, 3 dividers | → `.row` grid (BRD-09) |
| Group header | `.group-toggle` bar, `.subissue-group` header, `.column-head` | styles.css:504; subissues.css:31; board.css:93 | grey bar; Huly list header; colour slab | → `.group-head` (BRD-04/09) |

**Totals:** about 25 button-like classes, 6 chip/tag styles, 6 count/badge styles, 6 popover/menu shells, 2 calendars,
2 segmented controls, 5 avatar shapes.

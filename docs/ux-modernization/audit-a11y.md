# Audit: keyboard, accessibility, interaction and responsive behaviour

Scope: the Schoty web app (apps/web, v3.0.1, branch `feature/ux-modernization`) on the local stack at `http://localhost:5173`, signed in as the fixture owner. The audit checked keyboard-only core journeys, focus, menus and popovers, feedback, motion, the 1280/768/390 widths, 200% zoom and touch targets, and ran axe-core (WCAG 2.2 AA) in light and dark. Spec reference: docs/06-web-design.md.

Evidence lives in Playwright scripts in `apps/web/.build/a11y-*.mjs` (git-ignored; run with `node`) and screenshots in `.build/shots/audit-a11y/`. Each finding says whether it was **Observed** (script output or screenshot) or is a **Hypothesis** (inferred, not reproduced).

Severity: **High** blocks a core journey for some users · **Med** a real barrier or a lot of friction · **Low** polish or robustness.
Complexity: S < 1 day · M 1–3 days · L > 3 days.

Caveat: the dev stack was being edited during the audit (board column headers changed from tinted to white between runs), and another session added an "Audit Test" project. The findings describe the UI as it was on 2026-12-16.

## What already works (no action needed)

These were observed in the scripts:
- **Skip link and focus ring.** "Skip to content" is the first tab stop. Every control showed the 2px `rgb(56,139,255)` focus ring. A board card draws its ring through `.card:has(.card-link:focus-visible)`.
- **Keyboard card moves.** Alt+→ / Alt+← moved ATL-2 and announced "Moved ATL-2 to In progress." in a `role=status` region. The card kept focus.
- **Menus.** Shift+F10 opens the card actions menu with focus on its first item. ArrowDown moves through the items, and Escape returns focus to the card. The account menu handles Home/End, and Escape returns focus to "Account: …".
- **Focus restoration.** Focus came back to the originating card after closing the issue view (Escape), the ⌘K palette and the New issue dialog.
- **Issue properties.** Their accessible names are "Status To do", "Priority High" and so on. The status popup is a listbox that arrow keys drive, and Escape from the Priority popup returns focus to its button.
- **Shortcuts.** `C` opens New issue and `?` opens the shortcut list. Both respect the 1 s typing guard.
- **Tooltips.** They show on `:focus-visible` (Tab to "Issues" showed the bubble, `aria-hidden=true`). Escape hides the tooltip without closing the view underneath.
- **Feedback.**
  - Filter results: "Showing 25 of 25 matching issues." is announced.
  - Creating: "Created ATL-97 in Backlog." is announced.
  - A failed save (a mocked 500) shows the inline message "The server could not complete the request. Your priority edit is still here." with Try again and Discard my edits, in a live region (`failed-save.png`).
- **New issue drafts.** Escape closes the dialog and keeps the draft: the title was restored on reopen.
- **Reduced motion.** A global `@media (prefers-reduced-motion: reduce) { * { transition: none !important; scroll-behavior: auto !important } }`. No keyframe animations exist.
- **Reflow.** No horizontal page scroll at 390, 768, 1280 or 640×400 (1280 at 200% zoom).
- **Coarse pointer.** Most buttons grow to 44px, and opening New issue focuses the dialog, not the title field (spec rule).

## Findings

### RSP-01 — The board has no reachable New issue at phone width or 200% zoom
- **Surface:** the project Board page (`tab=board`, the project's default board), at ≤ ~760px wide (390 phone; 640 = 1280 at 200%).
- **Problem:** the board header never renders New issue on a project's default board (`Board.tsx:481`, `!view.projectDefault`). The spec's header says "on the right New issue and the view's '…'". On desktop the sidebar's New issue covers it. Under the narrow breakpoint the sidebar collapses, so the board shows no create action at all. The only path is Menu, then New issue inside the drawer (or `C` / ⌘K with a keyboard).
  - The hidden sidebar button stays in the DOM: `display:flex` with a 0×0 box, not `inert` or `aria-hidden`. It is the first `button "New issue"` match, so `getByRole('button',{name:'New issue'}).first().click()` waits on an invisible element. That is exactly the baseline capture failure.
  - Compare the Issues page: it has its own header New issue (84×44 at 390).
- **Evidence:** Observed (`a11y-rsp.mjs`):
  - m390 board: New issue `{w:0,h:0,vis:false}` is the only match; the click times out (3 s).
  - z200 board: the same.
  - After Menu, New issue is visible and works: the dialog is 356×473 and the dialog itself has focus.
  - Screenshots: `board-m390.png`, `nav-open-m390.png`, `new-issue-m390.png`.
- **Journey:** create an issue on a phone or at high zoom.
- **Severity:** High.
- **Proposal:**
  - Render the header New issue on every project page and drop the `projectDefault` exclusion. That only applies to per-column quick add, which the spec rules out ("no quick add, since new issues start in the backlog").
  - Under 768px show it as a 44px "+" icon button with the accessible name "New issue".
  - Make the collapsed sidebar `inert` (or `hidden`) so hidden duplicates leave the accessibility tree and test locators.
  - Fix `.build/capture.mjs` to target the visible button.
- **Complexity:** S. **Risk:** Low; check e2e that count "New issue" buttons (a spec note may be needed: ADR 0091 header).

### INT-01 — Focus is lost to `<body>` after adding a filter value
- **Surface:** Filter bar (Board, Issues and list views).
- **Problem:** the sequence is Filter, then Status, then a value. The draft chip's popover is replaced by the committed chip, a new `ChipItem` with a new key. The next Escape that closes the popover leaves focus on `<body>`, so keyboard and screen-reader users lose their place.
- **Evidence:** Observed (`a11y-kbd3.mjs`): "after Esc 2 → BODY". The URL had `filter={"kind":"status","value":"todo"}`.
- **Journey:** filter a board by keyboard.
- **Severity:** Med.
- **Proposal:** in `FilterBar.tsx`, when a committed chip's popover closes with focus inside it (or with nowhere to go), focus that chip's `.chip-edit` button. Also reuse a stable key for the draft-to-committed chip so the anchor survives.
- **Complexity:** S. **Risk:** Low (e2e qa2/v12 filter specs).

### INT-02 — The "Add a filter" field list ignores arrow keys
- **Surface:** the Filter popover (Status, Type, Priority, Assignee, …).
- **Problem:** the popover is a column of plain buttons. ArrowDown keeps focus on "Status", so only Tab works. Every other popup (card menu, account menu, property listboxes) uses arrows, Home/End and type-ahead, so this one is inconsistent.
- **Evidence:** Observed: "filter ArrowDown → Status" (unchanged). Screenshot: `filter-menu.png`.
- **Journey:** filter.
- **Severity:** Med.
- **Proposal:** give it `role="menu"` with `menuitem`s and the shared roving-focus helper the actions menu uses, or a listbox with a search field like the property pickers.
- **Complexity:** S. **Risk:** Low.

### INT-03 — Getting around the board takes hundreds of Tab presses
- **Surface:** Board.
- **Problem:** every card adds 5–6 tab stops: key link, Add assignee, Priority, Milestone, Due and "…" (hidden until focus). There is no arrow-key movement between cards or columns: ArrowDown, ArrowRight and `j` do nothing on a focused card. Reaching the first Done card takes about 150 Tabs.
- **Evidence:** Observed: "board tab stops 404 / cards 70". The Tab walk `TAB 41–45` shows the per-card stops.
- **Journey:** open a board card, then move it.
- **Severity:** Med.
- **Proposal:** one tab stop for the board, as a roving-tabindex grid:
  - ↑/↓ move within a column and ←/→ between columns. Alt+arrows still move the card.
  - Enter opens the card and Shift+F10 opens its menu.
  - The card's chips leave the tab order (`tabindex=-1`), reachable with Tab only while focus is inside the card, or through the actions menu.
  - Announce the position ("Card 3 of 25, To do").
  - Document the keys in the `?` list and in `#board-help`.
- **Complexity:** M–L. **Risk:** Med (e2e `tabTo` helpers, card buttons, the drag code).

### RSP-02 — Phone issue view puts status and priority below all content
- **Surface:** the issue view at 390.
- **Problem:** the properties column stacks after the description, sub-issues and activity. The Status button sits at y≈1396 of a 2029px page, so a phone user must scroll past everything to change status, the most common edit.
- **Evidence:** Observed: `status btn box y:1395.9`. Screenshot: `issue-m390.png`.
- **Journey:** edit status or priority on mobile.
- **Severity:** Med.
- **Proposal:** under 768px, show a compact wrapping row of property chips (Status, Priority, Assignee, Due) under the title, like the New issue chips. Keep the full list lower down or behind the "Properties" toggle.
- **Complexity:** M. **Risk:** Med (issue view layout, visual snapshots).

### RSP-03 — Some touch targets are small, and cards waste height on phones
- **Surface:** issue properties, the list, board cards (coarse pointer).
- **Problem:**
  - Issue property buttons stay 32px tall at 390 with touch, while other controls grow to 44px.
  - List selection checkboxes measure 14×14. The spec says the label provides 24px, so this needs checking.
  - Board cards spend a whole 44px row on the "…" button, so only about 3 cards fit on a 390×844 screen.
- **Evidence:**
  - Observed: Status 166×32 at m390.
  - Observed: `Select ATL-2 14×14`. That the label's hit area is 24px is a Hypothesis (unverified).
  - Observed: `.card-foot` 44px tall, holding only the menu. Screenshot: `board-m390.png`.
- **Journey:** mobile triage.
- **Severity:** Low.
- **Proposal:**
  - Under `(pointer:coarse)`, set `min-height:44px` on `.prop` rows.
  - Make the checkbox label 44px under a coarse pointer.
  - Move the card "…" into `.card-head` on narrow widths.
- **Complexity:** S. **Risk:** Low.

### RSP-04 — The phone header and navigation take up a lot of space
- **Surface:** shell and project header at 390.
- **Problem:**
  - The top bar plus the project header uses about 300 CSS px before the first card: the view switcher row, then the title row with "…", then the Filter row.
  - "Menu" is a bare text button.
  - The drawer pushes the page down instead of overlaying it.
  - After using New issue from the drawer and closing the dialog, the drawer stays open (`aria-expanded=true`), so the user returns to the drawer rather than the board.
- **Evidence:** Observed: screenshots `board-m390.png`, `nav-open-m390.png`; "menu expanded true" after the dialog closed.
- **Journey:** mobile navigation.
- **Severity:** Low.
- **Proposal:**
  - Merge the view switcher and the title into one row on narrow widths.
  - Use an icon plus "Menu" label.
  - Show the drawer as a modal sheet: `inert` page behind it, Escape or a scrim tap to close, focus returned to Menu.
  - Close the drawer when one of its commands runs.
- **Complexity:** M. **Risk:** Med (mobile e2e).

### INT-04 — The first load shows only "Connecting…"
- **Surface:** the shell or board on a slow network.
- **Problem:** with every API call delayed 2.5 s, the content area shows only "Connecting…". There are no skeleton columns or cards and no `aria-busy`, so the layout jumps when data arrives.
- **Evidence:** Observed: `loading state {busy:[], skel:0}`. Screenshot: `loading-board.png`.
- **Journey:** every first load.
- **Severity:** Low.
- **Proposal:** draw the shell and header at once, with skeleton columns and cards under `aria-busy="true"`, plus one polite "Loading board…". Respect reduced motion (no shimmer).
- **Complexity:** M. **Risk:** Low.

### INT-05 — The New issue dialog has no submit shortcut
- **Surface:** the New issue dialog.
- **Problem:** Ctrl/⌘+Enter does nothing, so creating by keyboard needs 9 Tabs from the title to "Create issue".
- **Evidence:** Observed: "dialog still open after Ctrl+Enter? 1". The Tab order is `DLG TAB 1–9`.
- **Journey:** create an issue.
- **Severity:** Low.
- **Proposal:** add ⌘/Ctrl+Enter = Create issue (enabled only when a title exists), and show it as a hint on the button and in `?`.
- **Complexity:** S. **Risk:** Low (the code-block Enter handling in the description must not conflict).

### A11Y-01 — Column card counts are labelled on a plain `<span>`
- **Surface:** Board column headers.
- **Problem:** `<span aria-label="25 cards">25</span>`: `aria-label` on a generic element is prohibited and screen readers ignore it, so the count is read as a bare "25".
- **Evidence:** Observed: axe "incomplete" `aria-prohibited-attr` (4 nodes), board light and dark.
- **Journey:** board orientation with a screen reader.
- **Severity:** Low.
- **Proposal:** use `25<span class="visually-hidden"> cards</span>`, or put the full name on the column `region` (already "Backlog N cards" in e2e).
- **Complexity:** S. **Risk:** Low (e2e matches `/^To do \d+ cards$/`).

### A11Y-02 — Borderless text fields show no focus indicator beyond the caret
- **Surface:** New issue title and description, the comment composer, the search field in property popups.
- **Problem:** the computed outline is `none 0px` on these fields. The comment composer card and the dialog title change nothing visible on focus, so with an empty field the caret is the only clue. This meets 2.4.7 only marginally and fails 2.4.13 (AAA).
- **Evidence:**
  - Observed: computed styles (`DLG TAB 14/15`, `ISSUE TAB 15`, "priority popup focus … outline none").
  - That nothing else changes visually is partly Hypothesis: the composer border was not pixel-compared.
- **Journey:** create an issue, comment.
- **Severity:** Low.
- **Proposal:** add `:focus-within` on `.composer` and the dialog body: a 2px `--focus` ring or a stronger border. Add a 1px underline on the focused borderless title.
- **Complexity:** S. **Risk:** Low (visual snapshots).

### A11Y-03 — The issue view takes focus on its container, not the title (Hypothesis)
- **Surface:** opening an issue from the board or list.
- **Problem:** focus goes to the `<section>` with no ring. Depending on the reader, its name may be read as the whole header text. Focusing the `h1` "ATL-n Title" (`tabindex=-1`) gives a shorter, predictable announcement.
- **Evidence:** Observed: focus target is `SECTION`. The screen-reader output was not tested, so the problem itself is a Hypothesis.
- **Journey:** open an issue.
- **Severity:** Low.
- **Proposal:** focus the `h1` on open. Give the section `aria-labelledby` pointing at that h1.
- **Complexity:** S. **Risk:** Low.

### A11Y-04 — Axe "needs review" items to check by hand
- **Surface:** board, issues, issue view.
- **Problem:**
  - `label-content-name-mismatch` (WCAG 2.5.3) is flagged as incomplete. Candidates: card links whose name adds the title to the visible "ATL-2", and property buttons named "Status To do".
  - `color-contrast` could not be computed over gradient backgrounds (column heads, sub-issue group headers).
- **Evidence:** Observed: axe incomplete results (`a11y-inc.mjs`). Manual check: the column-head text is `rgb(27,31,39)` (light) and `rgb(230,232,236)` (dark) on near-white or near-black, so it passes.
- **Severity:** Low.
- **Proposal:** make sure each accessible name starts with the visible text; it already does for the cards and properties. Add a contrast unit test for the column-head gradient tokens.
- **Complexity:** S. **Risk:** Low.

## axe-core results (WCAG 2.2 AA: wcag2a, wcag2aa, wcag21a, wcag21aa, wcag22aa)

Script: `apps/web/.build/a11y-axe.mjs` (full JSON in `.build/a11y-axe.json`), plus `a11y-misc.mjs` for open popovers. Viewport 1280×800 and reduced motion off. Dark was confirmed: `body` background is `rgb(29,33,37)`.

| Surface | Light: violations | Dark: violations | Incomplete (manual review) |
|---|---|---|---|
| Home (`page=home`) | 0 | 0 | color-contrast |
| Project board (ATL) | 0 | 0 | aria-prohibited-attr (4), color-contrast, label-content-name-mismatch |
| Issues page (ATL) | 0 | 0 | label-content-name-mismatch |
| Issue view (ATL-5) | 0 | 0 | color-contrast, label-content-name-mismatch |
| Settings › Workflows | 0 | 0 | none |
| New issue dialog | 0 | 0 | none |
| Status listbox (issue view) | 0 | 0 | none |
| ⌘K palette | 0 | 0 | none |
| Account menu | 0 | 0 | none |
| Filter › Priority popover | 0 | 0 | none |
| Card actions menu (Shift+F10) | 0 | 0 | none |

Automated coverage is clean. The open risks are behavioural (focus, keyboard efficiency, narrow layouts), which axe cannot see.

## Not covered or not verified

- Real screen readers (NVDA, VoiceOver): announcements were checked through live-region text only.
- Touch drag and drop on a real device; the New issue dialog at 640×400 with a long description; the Settings pages beyond axe.
- Browser text-only zoom: the 200% check used a 640px viewport, which is equivalent for reflow. e2e `ux.spec.ts` already covers rem-based text scaling.

## Test data touched

- ATL-2 moved to In progress and back to To do.
- ATL-7 status set to Done and back to To do.
- Created ATL-97 "A11y audit keyboard-created issue" (Backlog).
- The New issue draft was cleared.
- The ATL-8 priority save was mocked to fail, so the server is unchanged.

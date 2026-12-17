# Component inventory

The full "before" inventory, with file and line references, is Part 2 of [audit-visual.md](audit-visual.md). This file
records what happened to each family on this branch.

**Approach.** The audit proposed consolidating into new class names (`.btn`, `.prop-chip`, `.row`, …). This branch did
not rename classes: the e2e suite and 40+ CSS files key on the existing ones, and renaming adds churn without changing
what users see. Instead every family now draws from one token set (ADR 0133), so variants that were different by
accident now match. Class consolidation stays a recommendation (FINAL-REPORT.md).

| Family | Before | After | Where |
|---|---|---|---|
| Buttons (base, secondary, quiet) | Filled accent; wait cursor when disabled; hover by `filter`. | Same classes; token colours, 120ms transition, `not-allowed` + 50% when disabled, `[aria-busy]` progress cursor; secondary has a panel fill and line border. | `styles.css` |
| Overflow "…" | Text glyph at four sizes and weights. | One three-dot mask icon for every `.menu-button`. | `styles.css` |
| Card property buttons | 28px bordered chips; placeholders read as data. | 24px ghost buttons; unset ones icon-only and hidden at rest on fine pointers, shown on hover/focus. | `board.css` |
| New issue chips | 36px bordered. | 30px pills, muted until set. | `new-issue.css` |
| Status lozenge | Uppercase 700. | Sentence case 500. | `styles.css` |
| Status icon | Coloured on the board only. | Category colour in lists and group headers too. | `lists.css`, `board.css` |
| Label chip | Four drawings; reused status colours. | Pill with a dot; select-popup dots use their own categorical hues. | `styles.css`, `select-popup.css` |
| Counts | Six styles. | Column count is a pill; list group counts faint; other badges unchanged. | `board.css`, `lists.css` |
| Progress | Epic ring + chip; milestone stacked text. | One bar + "n/m" for epics; milestone rows with a bar. | `lists.css`, `ProjectViews.tsx`, `Milestones.tsx` |
| Avatar | Five shapes. | Round with an accent tint in the shell and select popup; activity avatars per WP5. | `styles.css`, `select-popup.css`, `activity.css` |
| Menu / popover / select popup | Three shadow recipes. | `--overlay-bg`, `--shadow-2`, `--radius-md` everywhere. | `styles.css`, `select-popup.css` |
| Dialog | 3px radius, navy backdrop. | 12px radius, `--shadow-3`, neutral `--backdrop`, short enter animation (off with reduced motion). | `styles.css`, `new-issue.css` |
| Tooltip | Hard-coded colours. | Unchanged shape; colours from `huly.css` aliases. | `tooltip.css`, `huly.css` |
| Inputs | Borders below 3:1 in places; mixed focus. | `--input-line` border (≥3:1), box-shadow focus ring, faint placeholder. | `styles.css` |
| Board card | Faint fill, accent ring on hover. | Raised surface, hairline border, shadow on hover; focus ring for keyboard only. | `board.css` |
| Column header | Saturated slab. | 2px category rule, name, count pill. | `board.css`, `huly.css` |
| List row / group header | Rows misaligned; grey header bar. | Fixed slots per property; sticky header with hairline. | `lists.css`, `IssueRows.tsx` |
| Settings section nav | 15 flat tabs. | Grouped list in a left column; one scrolling row on narrow screens. | `settings.css`, `admin/Settings.tsx` |
| Top-bar search | Bare form field. | Filled quiet field with icon and a Commands button showing the shortcut. | `styles.css`, `Search.tsx` |
| Navigator | Uppercase project pills; mixed colours. | Sentence case names, 20px tinted key tiles, muted group captions. | `navigator.css` |
| Calendars, segmented controls, disclosures | Two calendars, two segmented controls, six disclosure styles. | Unchanged apart from token colours. Recommendation. | — |

# Huly New issue dialog measurements (ADR 0088)

Measured 2026-12-12 from the self-hosted Huly tracker (0.7.426), light theme, 2560×1222 window, via computed styles of the open dialog and of each chip's popup. Sizes are CSS pixels; Schoty writes them as multiples of `--px` (1rem/14, the root font size) in `apps/web/src/css/new-issue.css`.

## Card
- `.popup` 720×392 (with two rows of chips) at x 920 (centred), y 183; radius 8px; shadow 0 0 8px rgba(0,0,0,.2); white.
- Header 76px tall, padding 0 24px, flex space-between. Left: project button 28px (padding 0 12px, 13px, radius 6px, bg rgba(0,0,0,.02), border 1px rgba(0,0,0,.09), 16px icon + 6px), 8px gap, template button 28px ("No template", text .6), a 16px "›" (rgba(0,0,0,.6)) with 8px after, "New issue" 14px/21px, then the type button 28px (icon, "Issue", caret) 8px after. Right: close, a 28×28 ghost button with a 20px icon.
- Content box padding 8px 24px; title field 12px inside it (x 956, y 279), 20px font, 27px tall, placeholder "Issue title"; description 12px inside (y 330), 37px tall when empty, placeholder "Add description...".
- Chip pool: margin 8px 24px 24px; each chip 36px ("large"), margin 8px 8px 0 0, padding 0 12px, 13px, radius 6px, faint bg and border; order Backlog (status), No priority, assignee (avatar + name), Labels, No component, 0h, Milestone, Due date, Set parent issue….
- Footer: padding 16px 24px, border-top 1px rgba(0,0,0,.09), row-reverse: Create issue (primary, 36px, padding 0 12px, disabled bg rgba(0,0,0,.12) text .4 until a title) and on the left an attach ghost button 36×36 with a 16px icon.

## Select popup (priority, assignee, labels, project, template, milestone, component, type)
- Opens 16px under the chip, left-aligned with it. 236px wide (labels 272), radius 8px, border 1px rgba(0,0,0,.09), shadow 0 0 8px rgba(0,0,0,.2).
- Header: padding 8px, border-bottom 1px rgba(0,0,0,.09), margin-bottom 8px; the search field 36px, padding 0 4px 0 8px, bg rgba(0,0,0,.08), radius 4px, focus ring 0 0 0 1px rgb(81,144,236); 16px search icon (.6) + 8px; input 14px. Placeholders: "Set priority…", "Assignee", "Search…".
- Rows: 36px, margin 0 8px, radius 4px, padding 4px 8px; 16px icon (.6) + 8px; label 14px; a 16px check (.6) on the chosen row; the active row bg rgb(235,235,235). Priority 251px tall for five rows.
- Assignee: groups "Current user", "Members", "Other" — headings 21px, padding 4px 16px, 10px/500 uppercase; 1px separators with 8px around; rows 38px with a 28px avatar.
- Type: no search; 200px wide, 8px space on top, rows as above.

## Due date
- A 584×555 card placed over the dialog (top 183, centred). Header padding 24px: "Due date" 16px/500 and a 16px close (.5). Content padding 0 24px 24px: "Needs to be completed by this date" 14px (.6), 4px, a typed date "DD.MM.YYYY" 20px in a 48px row; 24px; two months 252px wide side by side: month name 16px/500 in a 36px header (the second with ← → arrows), weekday captions Sun…Sat 16px (.6) with a line under them, days 32×32, 16px, radius 4px, other months .3, today outlined/filled light. Footer with Save (primary).

## Parent
- A 640px select popup placed over the dialog (top 183, centred), search "Set parent issue…", rows 46px: status icon, key (14px, 12px after), title (.8), across projects.
- Screenshots: `huly-priority.png` (a select popup) and `huly-due.png` (the due date card). The dialog, assignee and parent popups are described above only: those screenshots show other people's names and private issue titles.

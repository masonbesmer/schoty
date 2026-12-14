# Huly issue view, sub-issues, tooltips and comment actions (ADR 0092)

Measured 2026-12-14 from the self-hosted Huly tracker (0.7.426) in its dark theme, 2560×1222 window, on an issue with a parent, four sub-issues and comments, via computed styles, hovering each control and reading Huly's own CSS rules and theme variables from `document.styleSheets` (light values are the `.theme-light` rules; the theme was not switched). Board-card tooltips were read on a project's board. Nothing was saved in Huly: popups were opened and closed without picking. CSS pixels; Schoty writes them as multiples of `--px` (1rem/14). No screenshot is kept: it shows private issue titles and people's names.

## Title and description
- Title `.antiEditBoxInput` 20px/400, colour `--theme-caption-color` (light `#000`, dark `#FFF`).
- Description (`mt-6`, 24px under the title) 14px/21px, `--theme-content-color` (light `rgba(0,0,0,.8)`, dark `rgba(255,255,255,.8)`).
- Panel `--theme-panel-color`: light `#FFFFFF`, dark `#161719`. Schoty's content card in dark was rgb(34,39,43), lighter than Huly's list rows (`#1D1F23`), so the rows read darker than the page: the inverted contrast the operator saw.

## Sub-issues header (`flex-between mb-1`, 32px, 4px over the list)
- Left: "Sub-issues (n)" ghost button 32px, 13px, content colour, chevron 16px.
- Right (gap 8px): two `hulyButton tertiary small` 32×32 (radius 6px, transparent; hover `--button-tertiary-hover-BackgroundColor` light `#1725471a`, dark `#d1d5de1a`; active `#17254726` / `#d1d5de26`), then two ghost 32×32. Tooltips, in order: "Customize view", "Customize view", "Open sub-issues", "Add sub-issue".
- First popup (280×153): Grouping [Status | Task type | Assignee | Priority | Milestone | Created by | Modified by | No grouping], Ordering [Manual | Task type | Status | Priority | Modified date | Created date | Due date], "Use colors" switch (on).
- Second popup (200×352): "Restore defaults" and one switch each (all on by default): Priority, Identifier, Status, Task type, Title, Sub-issues, Comments, Attachments, Labels, Extensions, Milestone, Component, Due date, Estimation, Modified date, Assignee.

## Sub-issue list (`list-container`)
- Each group is a `listGrid-container`: radius 4px, a 1px `--theme-list-border-color` border drawn over it (light `rgba(0,0,0,.09)`, dark `rgba(255,255,255,.05)`); groups 8px apart.
- Group header `categoryHeader flat`: 40px, padding 0 6px 0 12px, top radius 4px, background `linear-gradient(90deg, <header colour>, <page colour>)` — measured dark `#22242A → #161719` for "No grouping" (`--theme-list-subheader-color` → `--theme-bg-color`; light `#EEEEF0 → #F1F1F4`). Chevron 16px (12px after it, caption colour, turned 90° when open); name 14px/500 content colour; count 8px after, `--theme-darker-color` (40%). On hover: "+" ("Add issue...") and a select button.
- Rows `listGrid`: 44px, padding 0 40px 0 12px (a 16px drag strip on the left), background `--theme-list-row-color` (light `#F7F7F8`, dark `#1D1F23`), colour caption, 1px `--theme-divider-color` line between rows (light `rgba(0,0,0,.06)`, dark `rgba(255,255,255,.06)`), last row bottom radius 4px; hover/selected `--highlight-hover` (light `#E8E8E9`, dark `#2A2E34`).
- Row parts: select checkbox 16px (tooltip "Select"), priority 16px, key (63px), status icon 16px (14px before it), title (8px before it, grows), list buttons 28px (padding 0 8px, radius 24px, 13px, `--theme-list-button-color` light `#F2F2F4` / dark `#22242A`, 1px `rgba(…,.09)` border; comments count: hover shows the thread), a compression bar (component, milestone), a 1×24 divider (`--theme-list-divider-color`, 14px before, 6px after), estimation "0h", a divider, the modified date (tooltip "Updated Dec 02, 2026, 11:41 PM"), the assignee 24px (tooltip "Assigned to <name>"). Priority, key, status and title show no tooltip.

## Tooltips (`.tooltip`)
- `position: fixed`, padding 8px, 12px text, centred, `--theme-tooltip-color` on `--theme-tooltip-bg` (light `#FFF` on `#444248`, dark `rgba(255,255,255,.8)` on `#2C3139`), border 1px `--theme-popup-divider` (light `rgba(0,0,0,.09)`, dark `rgba(255,255,255,.08)`), radius 4px, shadow `0 0 .5rem rgba(0,0,0,.2)`, 33px tall for one line. Placed 8px (`.5rem`) under the element, centred on it (`translateX(-50%)`), above when there is no room.
- Delay: shown within one frame of the pointer arriving (measured 17–18ms), hidden at once on leaving.
- Issue header: close none; "…" none; "Copy issue URL to clipboard"; settings "Class setting"; layout none; aside toggle "Sidebar".
- Parent card: "Open parent issue"; the sibling count opens a hover list of the parent's sub-issues; "Unset parent issue" on the button beside it.
- Insert row: "Attach", "Record", "Table", "Mention", "Emoji", "Text Templates"; the comment box adds "Send".
- Side panel: Status "Set status…", Priority "Set priority…", Assignee "Assign to...", Component "Add to component…", Milestone "Add to Milestone", Collaborators "Collaborators"; Labels, Created by and the time fields none.
- Activity: the "All" tag and filter none; author name "<name> <time> local time"; time "Nov 27, 2026, 12:28 AM".
- Board card: priority "Set priority…", component "Add to component…", milestone "Add to Milestone", assignee "Unassigned" / the person, estimation "0h", comments count opens the thread; status icon, key and parent none.

## Comment hover toolbar (`activityMessage-actionPopup`)
- The message (`activityMessage hoverable filledHover`): padding 8px 16px, radius 4px, hover `--global-ui-BackgroundColor` (light `#1530720D`; dark declared without its `#`, so no hover colour is drawn in dark).
- Toolbar: absolute, top −12px, right 12px; 166×38; padding 2px; radius 6px; border 1px `--global-subtle-ui-BorderColor` (light `#1530720D`, dark `#A5BDFF0D`); background `--global-surface-01-BackgroundColor` (light `#F8F9FA`, dark `#0E0F10`); shadow `8px 12px 16px 4px` `--global-popover-ShadowColor` (light `#0E131E1F`, dark `#0E131E59`).
- Buttons, in order, 32×32 tertiary, radius 6px: "Add reaction", "Save for later", "Pin", "Reply to thread", "More actions" (…). The same five on change entries.
- "More actions" menu (133px wide, icon 16px + 8px + label): own comment — Edit, Copy link, Delete; another's comment (as a manager) — Copy link, Delete; a change entry — Copy link.

# Huly sub-issues list (issue view, below description), dark

## Section header (32px)
- Left: ghost button "⌄ Sub-issues (18)" 13px rgba(255,255,255,.8) with small chevron; toggles collapse.
- Right: icon buttons 32x32 radius 6px colour rgb(142,153,175): sort/order, view options (sliders), open as full list (box-arrow), "+" add sub-issue. 8px gap.
- Bottom border 1px rgba(255,255,255,.06) under the header row.

## Group container
- Rounded 4px container with bg slightly lighter than the page (rgb(29,31,35) rows on rgb(26,27,31)-ish), border 1px rgba(255,255,255,.06).
- Group header row 40px: caret ▾, "No grouping" 14px/500 rgba(255,255,255,.8), count 14px rgba(255,255,255,.4) 8px after; right: two ghost icon buttons.

## Row (44px), padding 0 18px 0 12px, bottom border 1px rgba(255,255,255,.06), bg rgb(29,31,35); hover lighter
- [unread dot 8px accent blue, shown only if unread] [checkbox 16x16 radius 4px, shown on hover]
- priority bars icon 16px (muted) — 
- KEY "MOON-183" 14px rgba(255,255,255,.5), fixed width ~72px
- status icon 16px (category icon: circle dashed = backlog/todo, half circle = in progress, check-circle green rgb(…) = done)
- title 14px white, truncates with ellipsis, flex 1
- optional pills (radius 24px, h28, padding 0 8px, bg rgb(34,36,42), border 1px rgba(255,255,255,.09), 13px): comment count bubble icon, sub-issue progress "4/4", label pill with 8px colour dot + name
- 1x24 vertical divider rgba(255,255,255,.09)
- date "Nov 22" 12px rgba(255,255,255,.6) (modified/due date)
- assignee avatar 24x24 radius 20% (empty: outlined person icon box)
- drag handle ⋮⋮ 12px wide on the far right (reorder)

## Schoty mapping
Use existing child/sub-issue data on the issue view (whatever IssueView/IssueRelations renders today). Keep existing add-sub-issue flow behind the "+" button (quick-add input appears inline at the bottom of the list when pressed). Status icon by category; priority bars icon; due date if set else updated date; assignee avatar(s) (first one); comment count only if the API already returns it (don't add API fields). Drag handle only if reorder exists; otherwise omit.

# Huly activity section (issue view, bottom), dark

## Header (40px, bottom border 1px rgba(255,255,255,.06))
- Activity icon 16px + "Activity" 16px/400 rgb(247,248,248), left padding 24px.
- Right: filter tag "All" (14px, padding 5px 8px, radius 4px, bg rgba(255,255,255,.03), border 1px rgba(255,255,255,.09)) — click opens filter menu: All / Comments / Changes (attributes) ; then a 28x28 ghost "configure" (sliders) icon button.

## Comment composer (directly under header, at the TOP — newest-first)
- Box radius 6px, border 1px rgba(255,255,255,.1), min height 88px; editor with placeholder "Start typing..." (14px) padding ~12px 16px.
- Bottom toolbar inside the box: [paperclip] [camera] | [@] [emoji] | [doc+]  ... right-aligned send arrow button (32x32, colour rgba(255,255,255,.4) disabled, brighter when there is text). Enter sends, Shift+Enter newline.
- Selecting text inside shows the same bubble format menu as the description.

## Feed items (newest first), each `.activityMessage` padding 8px 16px, radius 4px, hover bg subtle (filledHover)
- Avatar 40x40 radius 20% on the left (initials on a colour tile).
- Line 1: name 14px/500 white, then 12px rgb(193,201,214) "left a comment" / "changed description" / nothing, "at 11/22, 11:07 PM".
- Content 14px white, 16px below avatar top (x offset 56px from avatar left):
  - Comment: rich text (full RichText rendering), long ones clamp with a centered "Show more" pill (radius 16px, bg rgba(…)) over a fade.
  - Attribute change: icon 16px + "Status set to **In Progress**" / "Priority set to High" / "Assignee set to X", "New sub-issues:" + list of linked titles in accent blue rgb(77,127,245) 14px/500.
  - Description change: "changed description" + "▸ Show more" toggle that expands a diff/new text.
  - Consecutive changes by the same person within a few minutes merge under one avatar+name header (subsequent lines just show icon + text).
- Hover toolbar (absolute, top-right, -11px above): bg rgb(14,15,16), radius 6px, border 1px rgba(165,189,255,.05), padding 2px, buttons 32x32 colour rgb(142,153,175): emoji reaction, reply-in-thread, bookmark/pin, copy link, "…" (edit/delete for own comments).

## Schoty mapping
Use the existing activity/history + comments APIs (apps/web/src/Activity.tsx). Implement: header with filter (All/Comments/Changes — client-side), composer on top with icon toolbar + send icon (reuse DescriptionEditor or the existing comment editor with insert row), avatar tiles, merged consecutive change entries, "Show more" clamp, hover toolbar with only actions Schoty supports (copy link to comment, edit/delete own comment, reply/quote if exists, reactions only if API exists — otherwise omit). Keep existing comment edit/delete permissions and If-Match behavior.

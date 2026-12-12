# Huly issue header (top bar of the issue panel), dark

- Bar 56px tall, padding 0 16px, bottom border 1px rgba(255,255,255,.06).
- Left: close "×" icon button 32x32 radius 6px; then a 1x32 divider rgba(255,255,255,.06) with 12px margins; then breadcrumb 14px: project icon + project name link (rgba(255,255,255,.8)) › "MOON-13" (muted rgb(138,143,152)) "(Epic)" muted.
- Right: icon buttons 32x32 radius 6px, 8px apart, colour rgba(255,255,255,.8), transparent: "…" more menu, copy link (chain icon), settings (gear), layout toggle, and a "toggle properties aside" icon (sidebar-right icon) which is pressed (bg rgba(255,255,255,.08)) while the aside is shown.
- NO text buttons ("Copy link", "Properties" text) and NO transition buttons.

## Title block (content column, below bar)
- Title: large editable text, 20-24px/500 white; directly under it the description editor.
- NO status chip + Start/Approvals row under the title. Status lives in the properties aside as a picker (first row).

## Schoty decision (operator, 2026-12-12): "Status chip picker"
- Remove Start/Complete/Cancel etc. transition buttons from the header.
- Status is shown as the first row of the properties aside (icon + name); clicking opens a picker listing only the transitions allowed from the current status (existing workflow rules). Blocker/approval prompts still appear when a choice is picked (reuse the existing transition flow / dialogs).
- "Approvals" link moves to the "…" more menu (or a properties row if it carries a count).
- Header bar: × close (if the view is a panel) | breadcrumb Project › KEY | right icons: … (more menu holding existing actions: copy link, move, delete, approvals…), copy-link icon, properties toggle icon (pressed state). Use Schoty's own SVG icons (no Huly assets).

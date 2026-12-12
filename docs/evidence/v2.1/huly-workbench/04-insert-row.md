# Huly description insert-button row (below the description editor), dark

- Row height 44px, buttons 32x32 ghost, radius 6px, icon 20px, colour rgba(255,255,255,.8), gap 6px. Dividers 1x24 rgba(255,255,255,.09), margin 0 3px.
- Order: [Attach (paperclip)] [Record video (camera)] | [Table (grid)] | [Mention (@)] [Emoji (smiley)] | [Insert template/"more" (doc+ icon)]
- Icon-only, tooltips on hover; no text labels.

## Schoty mapping
- Attach: upload a file to the issue (existing attachments/upload API) and insert a link/image into the description; if the issue already has an attachments section, Attach adds to it.
- Record video: SKIP (no feature) — leave it out.
- Table: existing insertTable (3x3 with header row).
- Mention: existing mention picker (single person).
- Emoji: small emoji picker popover (native unicode list, a compact grid of ~100 common emoji + search by name; no external asset/font). Inserts text.
- Doc+ ("more"): menu with Code block, Math block, Divider (horizontal rule), Checklist — the block inserts Huly puts there.
- Current Schoty InsertRow (apps/web/src/Editor.tsx) has text buttons "Table" and "Mention" — convert to icon buttons with aria-label (keep accessible names "Table" and "Mention" so e2e still finds them), add the others.

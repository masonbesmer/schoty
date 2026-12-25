# ADR 0161 — Issue view: show what can be changed, and group the column

- Status — Accepted
- Date — 2026-12-19
- Amended by — ADR 0191 (§5: the panel stands beside the text from 840px, not 720px; "Status history")
- Amends — ADR 0086 (properties column), ADR 0089 (issue view layout), ADR 0133 (one design language)
- Evidence — operator review of the full-page issue view (MKT-3 on the dev fixture), 2026-12-19: "sparse and flat",
  "can't tell what is clickable, can't tell what is changeable", "colorless"; variants chosen in Impeccable Live

## Context

The full-page issue view read as one flat white surface. In the properties panel every value looked like plain text:
an editable value, a read-only one (Type, Project, Updated) and an unset one ("Add value") were drawn alike, so the panel
did not say what could be changed. Status, the most used property, was a plain icon and name. In the main column the
sections whose only content is a button or a link (AI assist, Agent runs, Plugin links) each took a 40px heading and a
hairline over one lone control, and every part of the column was separated by the same 24px, so nothing grouped.

## Decision

1. The properties panel sits on the lane colour (`--lane`), one step back from the main column's panel colour, so the
   view has two planes. No card, border or shadow is added (ADR 0086 stands).
2. Status is drawn as its category lozenge (icon and name; ADR 0133's lozenge, 13px). Its accessible name is unchanged.
3. An editable value's hit area covers its row, label included, reaching 12px past the row on either side: the row
   shades as one on hover and its label darkens. Read-only values (and every value for a viewer) are muted and never
   react. Unset values use the faint colour, as docs/06 already required.
4. A main-column section whose whole body is its buttons or a single entry is one row between hairlines: the heading in
   a 128px column, as the panel's labels, the body beside it. Consecutive rows share a hairline.
5. With the panel beside it (view wider than 720px) the main column is 920px (was 864px), 40px above and 64px below,
   and reads as bands: the parent card, title, description and insert row are one tight group (16px, 10px), 36px
   separates the parts below, and Activity starts 52px down. The stacked narrow layout keeps its 24px rhythm.

CSS only, apart from a `tone` prop on the property chip that wraps the status icon and value in the lozenge; the DOM
order, roles and accessible names the Playwright suite uses are unchanged.

## Consequences

- Clicking a property's label now opens its picker, so the label text cannot be selected with the mouse.
- The lozenge adds a second use of status colour in the panel (the State history icons are the first); it stays a mark,
  not a fill (Mark, Not Slab).
- The iOS app is unaffected (change freeze).

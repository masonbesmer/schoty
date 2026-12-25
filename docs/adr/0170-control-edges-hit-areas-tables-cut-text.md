# ADR 0170 — Control edges, hit areas, tables and cut text

- Status — Accepted
- Date — 2026-12-22
- Amended by — ADR 0189 (§3: links of issue rows are ink with a muted key); ADR 0195 (§4: `.link-line`; §9: more in
  forced colours)
- Amends — ADR 0133 (tokens), ADR 0092 (tooltips), ADR 0085 §3 (text colours), ADR 0061 (background images), ADR 0162 §7 (timeline on touch)
- Evidence — pre-release QA of `develop` f275947: P16-003 to P16-006, P16-012, P15-005, P23-007, P28-003 and the findings that share their causes

## Context

The tokens were tested against plain surfaces only. `--line` (about 1.3:1) had become the edge of some fifteen kinds of
control, `--input-line` missed 3:1 on the canvas, and accent text missed 4.5:1 on its own tints. Components set their own
heights after the coarse-pointer token, so many controls stayed 12 to 32px for touch, and bare checkboxes were 14px
everywhere. Tables scrolled sideways without showing it, with their buttons in the hidden part. Cut text and facts that
only a `title` carried could not be read by keyboard or touch.

## Decision

1. **Two kinds of edge.** `--control-line` (`#858b97` light, `#6c7380` dark) is the edge of anything that can be clicked, picked
   or typed in, at least 3:1 on every surface; `--input-line` is its older name. `--line` and `--line-hover` only frame or
   separate: panels, cards, rows, chips that do nothing. A control that shows its name in text and has no edge (a quiet
   button, a tab, a row) needs none.
2. **Accent on its own tint.** `--accent-text` (80% accent in ink) is the text of a current or picked item, on `--accent-subtle`
   or `--accent-tint` (tiles). `--faint` and light `--success` darken a little so they also read on a hovered row. Selected text takes
   the ink. The token tests cover every surface, hover, press and tint, for the eight accents in both themes.
3. **Links in a line of words are underlined**, also outside paragraphs (`.records`, the back links). Links that are rows, tabs,
   chips or tiles are not.
4. **`--hit`** is the least hit area of something drawn smaller: 24px, 44px for a coarse pointer. A checkbox without words
   beside it sits in a `.check-target` label. A row's title link covers its row, under the row's own controls.
5. **Tables** use `TableScroll`. While columns are out of view the area fades at that edge and takes focus; the column of row
   buttons stays in view at the end. With `cards`, in 48rem or less (`cards="wide"`: 58rem) each row stacks as labelled values, so nothing scrolls
   sideways on a phone.
6. **Cut text** says so in one way: `cut(text)` on the box that cuts it shows the whole text on hover and focus, only while it is
   cut. Where there is no hover, lists give a title a second line. An explanation that is on screen nowhere else is an
   `InfoTip`: a button that shows it on hover, focus or tap and is described by it.
7. **Text colours** keep the stored `#rrggbb` (no data change; any client or export reads the same value). The seven the menu
   offers also get their name (`data-text-color`), and each theme draws its own readable shade. Other colours, from pasted text, are shown as
   stored.
8. **Image boards**: a lane is a light wash of the panel over the image, and an empty lane's text sits on the same 85% band as
   the column heads.
9. **System settings**: `prefers-contrast: more` turns every line into a control edge and tertiary into secondary text; forced
   colours outline the current item. Icons are sized in rem.

## Consequences

- New controls take `--control-line`; the token test fails if a surface change drops an edge or a text step under its ratio.
- Tertiary text (`--faint`) is not for a pressed surface or a hovered notice; it steps up to `--muted` there.
- `apps/web/e2e/qa5-css.spec.ts` checks page width and the three axe rules over the main routes at phone and desktop sizes.
- The iOS app keeps its own colours; the text colour shades and the darker tertiary step are listed for it to catch up on.

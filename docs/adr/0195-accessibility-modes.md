# ADR 0195 — Focus, touch areas, forced colours and what is read out

- Status — Accepted (chosen during the QA and design pass; not reviewed by the operator yet)
- Date — 2026-12-24
- Amends — ADR 0169 (focus after an action), ADR 0170 (hit areas, forced colours)
- Evidence — QA and design pass on `develop` d311c32, 2026-12-24: findings R09a and R09b, R04b-1, R10-2, R13-5, R13-6

## Context

The pass ran axe on 91 routes in both themes at a desktop and a phone size and on the overlays they open, and went
through the main routes by keyboard, at 200% zoom, at 320px, with wider text spacing, reduced motion and forced colours.
Most of what it found was one cause in many places: 24 kinds of control with a touch area under 44px, switches and bars
that vanish in forced colours, headings that skip a level, and pages that change without a word to a screen reader.

## Decision

1. **Going to another page says its name** to screen readers, from the tab's title, once it is known. Focus stays on the
   link that was followed. It has a live region of its own, so it never replaces a message.
2. **Touch areas**: every frequent control has 44px on touch. A link alone on its line has an invisible area
   (`.link-line`), and buttons that wrap on a card are 20px apart so that their areas do not overlap. Accepted below
   that: the tools of sub-issues (36px wide) and Show password (42px tall).
3. **Forced colours**: whatever shows its state by a background has a system colour or an outline there: switches,
   progress bars, meters, unread dots, avatars, timeline bars, the current item, and every popover, menu and dialog,
   which have no border otherwise.
4. **Headings go down one level at a time.** A page whose sections had no level 2 has a visually hidden one, or its
   widgets are level 2. The project's name stays the level 1 heading of a project's pages; a run's name is that of a
   run.
5. **Focus returns after a confirmed action that takes a while**, also when its button is gone: to the next item, else
   the nearest heading. After Try again it goes to the heading of the part that arrived, if it was on the button.
6. **A disabled or unavailable control can still be read**: 80% opacity for `aria-disabled`, and ADR 0187 §11 for filled
   buttons.
7. **The focus ring is not cut and not covered**: list pages keep room for their stuck heads, dialogs for their heads
   and feet, and a ring that a scrolling box would cut is drawn inside. The New issue title's ring has the full focus
   colour.
8. **Reduced motion** covers pseudo-elements too.
9. **Typing the whole name to confirm** says that capital letters count, and says when the text does not match.

## Alternatives not taken

- Moving focus to the new page's heading: it takes the keyboard away from the navigator.
- Fewer tab stops in lists and on the board, tooltips that can be pointed at (WCAG 1.4.13 in full), and named regions
  for the two side panels: follow-ups, each changes how the keyboard or the pointer behaves.

## Consequences

- One Escape still closes a tooltip and the dialog under it together. A tooltip only repeats a name or shows cut text
  whole.
- axe still reports three best-practice remarks about landmarks (the navigator's resize handle, two side panels). No
  WCAG criterion fails by them.
- No screen reader was run: names, roles and live regions were read from the page.

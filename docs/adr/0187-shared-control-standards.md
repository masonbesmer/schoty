# ADR 0187 — One size, one mark and one surface for each shared control

- Status — Accepted (chosen during the QA and design pass; the operator asked for decisions to be made and recorded, and
  has not reviewed them yet)
- Date — 2026-12-24
- Amended by — ADR 0196 (a dialog's footer stands at the right, Cancel before the action)
- Amends — ADR 0088 (rows and footer of the popups), ADR 0091 §3 and §8 (title weight, current item), ADR 0133 (current
  item, avatar colours), ADR 0169 (confirmations), ADR 0176 §7 (result messages), ADR 0186 (avatar initials)
- Evidence — QA and design pass on `develop` d311c32, 2026-12-24: findings R13 (a code audit of the design system),
  R10-3, R10-5, R10-10, R10-17, R08b-5, R01-10

## Context

The audit found the same control built several ways: the filled button in seven geometries, choice rows of 28, 34, 36
and 38px, avatars in seven sizes and in status colours picked by a checksum of the name, a label chip built four times,
25 font sizes for a scale of seven, and menus, popovers and suggestion lists on three surfaces. The current item of a
set was a 10% tint, about 1.1:1 against its surface.

## Decision

1. **Buttons are 28px or 32px tall**: `--target`, or `--target-lg` for a view header, the navigator's New issue and a
   dialog's footer (at its right edge, Cancel first and the action last, ADR 0196; `.button-lg` elsewhere); 44px on touch. Radius `--radius`, weight 500. The block padding of buttons
   and fields is 3px, so a one-line one is exactly 28px (it was 29px). A link drawn as a button (`a.button`) is the same
   box. One exception: the submit of a signed-out card is 2.5rem (35px), the only primary action there.
2. **A choice is one row**: `--row`, 32px, 44px on touch, in menus, pickers, select popups, suggestions and the palette.
   People rows are the same height, with a 28px avatar.
3. **The current item has an edge as well as a tint.** A compact item (a switch segment, a strip tab, a pressed format
   button) takes `--current-ring`, a 1px inset accent edge, with `--accent-text` on `--accent-subtle`. A row (navigator,
   settings sections, palette, suggestions, a selected issue row) takes `--current-bar`, a 2px accent bar at its start,
   with ink text at weight 500. Both are box-shadows, so nothing changes size.
4. **Avatars are neutral circles in three sizes**: 20px on cards, sub-issues and chips, 24px in list rows and the
   navigator, 28px in Activity, select popups and the issue view. Initials are 10px (`--avatar-initials`) in the smaller
   two and 11px in the largest. A hidden or deleted person is a person glyph (`UnknownAvatar`), not initials of the
   placeholder.
5. **One label chip**: 12px muted text, a 6px dot, 20px tall, 24px where the chip is pressed. The dot has one of four
   hues by the label's name (`--label-0` to `--label-3`). In issue rows the chip has no edge and its dot is grey, as
   approved in ADRs 0183 and 0186.
6. **One overlay surface**: `--overlay-bg`, `--radius-md`, `--shadow-2` (its ring is the edge, there is no border) for
   popovers, menus, pickers and toasts. A dialog's title is the section heading, 16px/600, and stays at the dialog's top
   while its content scrolls. From the first key or press inside it a centred dialog keeps its top where it is and grows
   downwards.
7. **A menu never covers its button**: below it, else above, else beside it. Its items are in groups with a rule between
   them, what destroys comes last in the danger colour, and a letter key goes to the next item that starts with it.
8. **`ask()` has a tone.** Red is for what destroys or cannot be undone, and for replacing a credential that is in use.
   A question about anything else (join a workspace, turn off a field, issue a reset link) has the normal primary
   button. Every confirmation still opens on Cancel, or on the field where a name must be typed.
9. **A message about a failure stays** until it is dismissed or replaced: `announce(text, { failure: true })`. A
   confirmation goes after 5 seconds, or 60ms a character where that is longer, and waits while the pointer or focus is
   on it.
10. **A row's destructive action is neutral at rest** and red on hover and keyboard focus. Outside rows it stays red.
11. **A disabled filled button keeps its label readable**: ink on a mix of 45% accent and the surface, not half opacity.
12. **Weights are 400, 500 and 600.** 700 and 620 are gone; the project's name in the header is 16px/600.
13. **Colours do not transition**, on a switch or a field either. `--fast` moves positions, shadows and opacity.

## Alternatives not taken

- Leaving buttons at 29px and calling it 28: icon buttons of 28px then sit a pixel off the text button beside them.
- The tint alone for the current item, as ADR 0091 chose, or an edge all round for rows too: the first cannot be seen
  without comparing, the second boxes in every row.
- Two avatar sizes: 24px stays because the Issues page was approved with it.
- Colouring the label dots of issue rows too: left to the operator, since the grey was approved.
- Respelling every literal with its token and removing the older names (`--radius-lg`, `--raised`, `--overlay`,
  `--input-line`), and moving the rem-based files to the 4px `--px` grid: follow-ups, too wide to check in one pass.

## Consequences

- New tokens: `--px`, `--target-lg`, `--row`, `--avatar-sm`, `--avatar-md`, `--avatar-lg`, `--avatar-initials`,
  `--current-ring`, `--current-bar`, `--scroll-edge`, `--backdrop-canvas`. `--cat-backlog` and `--cat-canceled` darken
  in light (`#7d8490`) so a status mark keeps 3:1 on every surface; `tokens.test.ts` checks it.
- A button with a class of its own needs its own disabled colours; the shared rule covers buttons without one.
- `apps/web/DESIGN.md` states these values. Most visual baselines change.
- For iOS, see docs/IOS-DEBT.md.

# ADR 0190 — Board: lanes of one height, cards that do not change size

- Status — Accepted (chosen during the QA and design pass; not reviewed by the operator yet)
- Date — 2026-12-24
- Amends — ADR 0061 (image boards), ADR 0091 §5 (the card's head and text sizes), ADR 0133 (unset properties of a card),
  ADR 0176 §2 (a moved card)
- Evidence — QA and design pass on `develop` d311c32, 2026-12-24: findings R04-1 to R04-22 and R04b-1 to R04b-22, and
  REV2-14 and REV2-15 of the visual review

## Context

Hovering a card could add a line to it, because the buttons of its unset properties came back into a full row. A short
lane ended above the fold when the board was scrolled, so the space under it took no drop. A moved card jumped twice. On
touch the two unset buttons took a line of their own on every card.

## Decision

1. **Every lane is as tall as the tallest one**, and at least the board's area, in one grid row. Phones keep one lane at
   a time.
2. **Unset Priority and Milestone stand in the card's bottom corner** before "…", outside the flow, on hover or focus
   with a mouse and always on touch. A card has one size in every state, and no button ever covers its title. A card with
   nothing set has no row but its title, so with a mouse they and "…" stand in its head, before the avatar: with a
   one-line title it is 69px tall. The head keeps their room, so a long parent's or status' name ends before them. A
   card that names both its status and its parent has no room there and keeps a last row for them. On touch they stand at
   the start of a last row of their own, away from "…", and the card is 99px.
3. **The type icon follows the key**, so the keys of a lane share one edge. A card that names its status still differs.
4. **A moved card waits where it was, dimmed, and changes place with the server's answer**, in one step for both lanes.
   A reorder says the new position: "Moved KEY to position n of m in Column." One that is refused because the board is
   sorted or filtered says so in a message that stays.
   One move is sent at a time, and the board takes the next one as soon as an answer is drawn, not after it has been read
   again. A read that began before an answer is dropped, so it cannot put a card back. A move made while another is being
   sent is refused in words. After a refusal because the board had changed, the board is read again before the next move.
5. **More lanes sideways show as a faded edge**, as wide tables do. In a window 600px or shorter the board has no least
   height, so there is one scroller and not two.
6. **Why cards cannot be reordered is said once**: a saved sort above the board, a filter or sort chosen now in the line
   under it, so that filtering does not move the board.
7. **A lane that failed says so in its place** and draws no count. A filtered or sorted board is one request and fails
   once.
8. **Labels and count pills are 12px** (they were 11px). The title, the key and the 300px lane stay.
9. **On an image, the focus ring and the drop line have a rim** in the panel's colour, so they show on any picture.

## Alternatives not taken

- A row for the unset buttons on every bare card with a mouse too (99px): an empty strip at the foot of each one.
- The buttons of a bare card over the end of its title: they hide words of it. Room kept on the title's last line
  instead: a title that is cut ends at the card's edge, and CSS cannot end only its last line sooner.
- Hiding unset buttons on touch: they are in the menu, but ADR 0133 keeps them in view there.
- A stronger lane, status icons only where a lane holds several statuses, or larger cards: each is a change of palette
  or scale that ADRs 0091 and 0133 decided, so they are questions for the operator.
- A second move kept until the first is answered: its neighbours are those of a board that is about to change, and a refused
  first move would leave it without a start.
- A roving tab stop over the cards, and a direct "Move to <column>" in the touch menu: new behaviour, follow-ups.

## Consequences

- Public boards share the lanes. They are switched off on the test instance, so nobody has seen them with this change.
- In a window under about 300px tall only a sliver of the board is left. A floor of 12rem is the alternative.
- Card and board baselines change.

# ADR 0196 — Dialog buttons at the right, an issue's key in the palette, titles on relations

- Status — Accepted (the operator answered yes to all three on 2026-12-25; the side of the buttons and the details below
  were chosen while building and are not reviewed by him yet)
- Date — 2026-12-25
- Amends — ADR 0088 §5 (Clear in the date card), ADR 0089 §4 (relations), ADR 0169 §1 (`DialogActions`), ADR 0175 §5 (what
  the palette lists first), ADR 0187 §1 (a dialog's footer)
- Evidence — QA and design pass on `develop` d311c32, 2026-12-24: findings R03-17, R03c-5, R03c-16, R10-13, R12-5

## Context

Three questions of the QA and design pass were left to the operator. Thirty dialogs ended with the action and then Cancel at
the left, while New issue and the date card, laid out as he asked in ADR 0088, end at the right. Typing `ATL-43` in ⌘K only
offered a search. A related issue in the properties was a bare key, which says nothing without pointing at it.

## Decision

1. **One footer: at the right edge, Cancel first, the action last.** It holds for every dialog, confirmation and form in a
   popover, at every width, and it is one rule: `DialogActions` in a dialog, the classes `actions dialog-actions` for the same
   row elsewhere (the Fields popover, a filter's value, Export CSV, the fields a status change needs, the staged changes in the
   phone's bulk sheet). The link field in the editor's toolbar has the same order in its one line. The row is written in the order it is drawn, so Tab reaches Cancel and then the action. Of several
   actions the main one is last (Close, Copy Markdown, Download Markdown). A button that neither confirms nor closes stands
   at the left (`apart`): Clear in the date card, so it is no longer beside Save.
2. **What was agreed about confirmations holds**: they open on Cancel, or on the field where a name is typed; the action is red
   where it destroys (ADR 0187 §8), 14px from Cancel. "Open blockers" opens on Cancel too. In a form Enter still runs
   the action, because Cancel is not a submit button.
3. **Forms on a page keep their buttons at the left, the action first**: Settings, the comment box, a conflict or error notice
   with its two answers (also inside a dialog), and the bulk bar. A page's form is as wide as the page, and its reader is
   at its left edge; a button at the far right would be out of sight.
4. **While a status change asks for fields, only its own row is there** (Back, Move to …). "Keep the current status" returns
   with the list; × and Escape close as before.
5. **A key opens its issue.** When the text in ⌘K is a key of a project the reader knows, in any case, the first option is
   "Open ATL-43" and Enter opens it, over the page, as a result of the search box does. Only the shape and the project are checked: nothing
   is requested while typing, and a key with no issue shows the normal "Issue not available". A bare number does the same for
   the open project, after the commands it matches, since a view may be named "Sprint 43". The search stays the last option.
6. **A relation shows the key, muted, and the title**, as the parent card does, on one line cut with "…"; the whole title is
   the hover text and part of the link's name. Beside its label a title had about 75px at 1440px (46px on a phone), so in the
   panel the list takes the panel's whole width under the label; where the panel has room for both (below the issue on a wide
   screen) they stand side by side. No status: `RelatedIssue` does not carry it, and adding it is a contract change.

## Alternatives

- The action first at the left everywhere: fewer dialogs change, but the two the operator laid out would.
- `row-reverse` in CSS: the drawn order and the Tab order would differ (WCAG 2.4.3).
- The search box's suggestions in the palette: a request on every key, for a list the search box already has.
- A title in the value column: at the panel's width it shows one word.

## Consequences

- A hand that knows the old place finds Cancel nearer the middle and the action at the right corner. Nothing that destroys
  took the place of a harmless button: confirmations keep their focus on Cancel.
- A relation takes two lines for its first issue instead of one.
- A new dialog uses `DialogActions` and gets all of this; a hand-made `.actions` row inside a dialog is wrong.
- Relations of issues the reader may not see are still left out by the server, so no title reaches them.

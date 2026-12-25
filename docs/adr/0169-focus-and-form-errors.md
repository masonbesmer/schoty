# ADR 0169 — One place for focus and form errors

- Status — Accepted
- Date — 2026-12-22
- Amended by — ADR 0187 (`ask()` has a tone); ADR 0195 (focus after slow actions and Try again; the new page's name is
  read out); ADR 0196 (`DialogActions` ends at the right, Cancel before the action)
- Amends — docs/06 (accessibility paragraph) and its A15-10 rule on which control a confirmation opens on

## Context

Closing a dialog with Escape, × or Cancel left keyboard focus on the page body in most dialogs, because the `<dialog>` was
closed after React had removed it; a dozen callers carried their own workaround. Dialogs without a marked field opened on
×, so Enter closed them. Popovers stayed open when Tab left them and kept their place when a phone was turned. Errors of
several forms shared one message at the top of a section, often out of sight, with nothing on the field. Actions that remove
their own button (restore, release, decide, load more) dropped focus.

## Decision

1. **Dialogs** (`Dialog.tsx`). A dialog opens on the control marked `data-autofocus`, else its first field, else its first
   other control; never on ×. It records what opened it and gives focus back however it closes, before React removes it.
   `returnFocus` names another element where the opener is gone by then (a menu item). `DialogActions` is the last row, at
   the right: Cancel, then the action (ADR 0196); `safe` opens the dialog on Cancel. Every confirmation does, Move to trash included. × is a full `--target`.
2. **Popovers and menus** (`Popover.tsx`, `Menu`, `overlay.ts`). A popover opens on its marked control, else its first
   field. It closes when focus moves to something outside it. Popovers and menus are placed again when the window or the
   visible viewport changes size, and stay clear of the safe-area insets; one whose button is no longer drawn closes.
3. **Form errors** (`forms.tsx`). A `Form` shows its action's error at the first refused field it has (from the problem's
   `fieldErrors`, or a small table of codes), with `aria-invalid` and `aria-describedby`, and focuses the field; an error no
   field answers for shows at `FormError`, beside the submit button, and takes focus. The next edit clears it. A required
   text field with only white space is refused before anything is sent. An error of an action outside a form is scrolled
   into view when its message is out of sight.
4. **Focus after an action** (`focus.ts`, `LoadMore.tsx`). `focusAfter` moves focus to the first target that is on the page
   (the next row, the group's heading, the button that opened a panel) once the action's own control is gone, waiting
   briefly for refetched rows, else to the nearest heading. It stops as soon as the person uses the page. `focusSoon` shows a
   panel an action opened. Load more stays focusable while it loads, then focus moves to the first new item. The outcome is
   announced.

## Consequences

- Callers name targets; they no longer use `flushSync` and `.focus()` around closing a dialog.
- A failed submit moves focus from the button to the field or message. The message precedes the button, so Tab returns to it.
- The error marks and message are written to the DOM by `Form`, not passed through every field's props, so existing markup
  (`<label className="field">`) needs nothing. A control without a `name` takes a `data-field`.
- No API change. The iOS app is not affected (frozen); native forms have their own focus rules.

import { createContext, use, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { around, CONTROLS, focusOn, settle, trigger } from "./focus.ts";
import { isShown, onResize, pinnedTop } from "./overlay.ts";
import { Contained, marked } from "./Popover.tsx";
import { isTouch, takesTyping } from "./touch.ts";
import { isSubmitChord } from "./keyboard.ts";

/** The open dialogs, the one opened last at the end. */
const opened: HTMLDialogElement[] = [];

const Close = createContext<() => void>(() => undefined);

/** The control a dialog opens on: the one it marks with `data-autofocus`, else its first field, else its first button or link; never the header's ×. */
function first(dialog: HTMLElement): HTMLElement | undefined {
  // A closed popover inside the dialog may mark its own field.
  const usable = [...dialog.querySelectorAll<HTMLElement>(CONTROLS)].filter((item) => !item.matches(":disabled, .dialog-head *, .popover *") && item.tabIndex >= 0 && isShown(item));
  return marked(dialog, ", .popover *") ?? usable.find((item) => item.matches("input, select, textarea")) ?? usable[0];
}

/**
 * Keeps a centred dialog's top where it is once the dialog is in use (R02b-37): the browser centres a modal dialog by its
 * auto margins, so every change of its height (a row added by a choice, an answer arriving) would move its top by half
 * the difference, and the control just used with it. From the first key or press inside the dialog its top margin is
 * fixed at the centred place, so it grows and shrinks downwards; it moves up only when it would otherwise leave the
 * window. Until then, and again after the window changes size, the browser centres it: what loads before anything is
 * touched (a list of issues, a form's choices) does not leave it low. A dialog the stylesheet docks or anchors (the bulk
 * sheet, New issue on a phone) is not centred and is left alone.
 */
function pin(dialog: HTMLDialogElement) {
  let top: number | undefined;
  const room = () => document.documentElement.clientHeight;
  const hold = () => {
    if (top === undefined) return;
    top = pinnedTop(top, dialog.offsetHeight, room(), parseFloat(getComputedStyle(document.documentElement).fontSize));
    dialog.style.marginBlockStart = `${String(top)}px`;
  };
  const free = () => {
    top = undefined;
    dialog.style.marginBlockStart = "";
    dialog.style.marginBlockEnd = "";
  };
  const used = () => {
    if (top !== undefined) return;
    // The used margins, not the rectangle: the opening animation's transform does not move them. Centred means equal.
    const margins = getComputedStyle(dialog);
    const above = parseFloat(margins.marginTop);
    if (!(Math.abs(above - parseFloat(margins.marginBottom)) <= 1)) return;
    top = above;
    dialog.style.marginBlockStart = `${String(top)}px`;
    dialog.style.marginBlockEnd = "auto";
  };
  // Capturing, so the top is fixed before the key, press or change takes effect.
  const signs = ["keydown", "pointerdown", "input", "change"];
  for (const sign of signs) dialog.addEventListener(sign, used, true);
  const sized = new ResizeObserver(hold);
  sized.observe(dialog);
  const resized = onResize(free);
  return () => {
    for (const sign of signs) dialog.removeEventListener(sign, used, true);
    sized.disconnect();
    resized();
  };
}

/**
 * Dialogs behave as everywhere else (Laws of UX: Jakob's law, mental model, working memory, Fitts's law): the title at the top
 * left and the close "×" in the top right corner; Escape closes; Enter in a one-line field submits its form and Ctrl/Cmd Enter
 * submits it from anywhere in the dialog (a multi-line field, the editor); focus is trapped while it is open and goes back to
 * what opened it; the footer (`DialogActions`) ends at the right with Cancel, then the one primary action. `context` is a line
 * under the title that carries what the dialog is about (an issue's key and title), so nothing has to be remembered from
 * the page behind it.
 *
 * Modal built on <dialog>: the browser traps focus. It opens on the control marked `data-autofocus`, else on its first
 * field or other control, and closing it by any way (Escape, ×, Cancel, saving) gives focus back to what opened it. `returnFocus` finds
 * another element for that, for a dialog opened from something that is gone by then (a menu item, a popover). When the opener
 * is gone too, focus goes to the nearest heading (`focusAfter`). With `bare`, the dialog draws no heading or close button of
 * its own (the content brings them) and `title` is its accessible name.
 */
export function Dialog({ title, children, onClose, className, bare = false, returnFocus, context }: {
  title: string; children: ReactNode; onClose: () => void; className?: string | undefined; bare?: boolean; returnFocus?: (() => Element | null | undefined) | undefined;
  context?: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useId();
  // Read while the opener still has focus and its place on the page: showing the dialog may remove or disable it.
  const [opener] = useState(() => { const element = trigger(); return { element, path: around(element) }; });
  const back = useRef(returnFocus);
  useLayoutEffect(() => { back.current = returnFocus; });
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    const unpin = pin(dialog);
    // On a touch screen a text field is not focused on open: that raises the keyboard and iOS zooms to it. The dialog
    // takes focus instead (focus is still trapped and returns on close); the user taps the field to type.
    const enter = () => {
      const control = first(dialog);
      // A field that opens a list when it is focused leaves it closed here: it would cover the dialog's buttons (Picker).
      dialog.dataset.opening = "";
      if (control && !(isTouch() && takesTyping(control))) control.focus(); else dialog.focus();
      delete dialog.dataset.opening;
      return control !== undefined;
    };
    // A dialog that is still loading its content, or busy, takes focus itself and hands it on when a control can take it.
    const loading = enter() ? undefined : new MutationObserver(() => {
      if (document.activeElement !== dialog || enter()) loading?.disconnect();
    });
    loading?.observe(dialog, { childList: true, subtree: true, attributeFilter: ["disabled"] });
    opened.push(dialog);
    let last: Element | null = document.activeElement;
    const focused = (event: FocusEvent) => { last = event.target as Element; };
    dialog.addEventListener("focusin", focused);
    // Pressed again and again, Escape (or a phone's Back) makes the browser close a dialog although `onCancel` kept it, to ask
    // about unsaved text: it shows again as it was, under any dialog opened from it.
    const closed = () => {
      if (dialog.open) return;
      const above = opened.slice(opened.indexOf(dialog) + 1).filter((item) => item.open);
      const top = above.at(-1) ?? dialog;
      const focus = above.length > 0 ? document.activeElement : last;
      dialog.showModal();
      for (const item of above) { item.close(); item.showModal(); }
      if (!top.contains(focus) || !focusOn(focus)) (first(top) ?? top).focus();
    };
    dialog.addEventListener("close", closed);
    return () => {
      // This runs before React removes the dialog, so the page behind it is no longer inert when focus goes back.
      loading?.disconnect();
      unpin();
      dialog.removeEventListener("close", closed);
      dialog.removeEventListener("focusin", focused);
      opened.splice(opened.indexOf(dialog), 1);
      dialog.close();
      // Read at close on purpose: the latest `returnFocus`.
      const wanted = back.current;
      if (!wanted && !opener.element) return;
      if (!focusOn(wanted)) focusOn(opener.element);
      settle(wanted ? [wanted, opener.element] : [opener.element], trigger(), opener.path);
    };
  }, [opener]);
  return <dialog ref={ref} tabIndex={-1} className={className ? `dialog ${className}` : "dialog"} {...(bare ? { "aria-label": title } : { "aria-labelledby": heading })}
    onCancel={(event) => { if (event.target !== event.currentTarget) return; event.preventDefault(); onClose(); }}
    onKeyDown={(event) => {
      // Ctrl/Cmd Enter sends the form that has focus, from a multi-line field too; a control that handles the chord itself
      // (the editor, New issue) has prevented the default by then.
      if (event.defaultPrevented || !isSubmitChord(event)) return;
      const form = event.target instanceof Element ? event.target.closest("form") : null;
      if (!form || !event.currentTarget.contains(form)) return;
      // An open popup or menu inside the dialog keeps its keys, unless the form is its own.
      const layer = event.target instanceof Element ? event.target.closest("[popover], [role=listbox], [role=menu], .menu") : null;
      if (layer && !layer.contains(form)) return;
      event.preventDefault();
      form.requestSubmit();
    }}>
    {!bare && <header className="dialog-head">
      <div className="dialog-title">
        <h2 id={heading}>{title}</h2>
        {context && <p className="dialog-context">{context}</p>}
      </div>
      <button type="button" className="quiet dialog-close" onClick={onClose} aria-label="Close">×</button>
    </header>}
    <Close value={onClose}><Contained>{children}</Contained></Close>
  </dialog>;
}

/**
 * The last row of a dialog, at its right edge (ADR 0196): a Cancel that closes the dialog, then its action (`children`), the
 * main one last. Exactly one filled (primary or `danger-fill`) button goes in `children`; others are `secondary`. With `safe`, for something that cannot be undone, the dialog opens on Cancel, so a stray Enter does nothing.
 * `cancel` names it where nothing is cancelled. A form in a popover, or a step inside a dialog, draws the same row with the
 * classes `actions dialog-actions`; a button that is neither (Clear, Delete) comes first with the class `apart`.
 */
export function DialogActions({ children, cancel = "Cancel", safe = false, onCancel, apart }: {
  children?: ReactNode; cancel?: string | false; safe?: boolean;
  /** Outside a dialog (an inline form, an editor under a row): what Cancel does. The same order everywhere (Jakob's law). */
  onCancel?: (() => void) | undefined;
  /** A button that is neither Cancel nor the action (Delete, Clear): first in the row, set apart from them. */
  apart?: ReactNode;
}) {
  const close = use(Close);
  return <div className={onCancel ? "actions form-actions" : "actions dialog-actions"}>
    {apart && <span className="apart">{apart}</span>}
    {cancel !== false && <button type="button" className="secondary" data-autofocus={safe || undefined} onClick={onCancel ?? close}>{cancel}</button>}
    {children}
  </div>;
}

/**
 * The end of an inline form (not in a dialog), drawn in a dialog footer's order: `apart` first, then Cancel (`onCancel`; left
 * out for a form with nothing to cancel), then the one primary (`children`) last, at the end edge (Jakob's law, Fitts's law).
 */
export function FormActions({ children, onCancel, cancel = "Cancel", apart }: { children: ReactNode; onCancel?: (() => void) | undefined; cancel?: string; apart?: ReactNode }) {
  return <DialogActions onCancel={onCancel ?? noop} cancel={onCancel ? cancel : false} apart={apart}>{children}</DialogActions>;
}
const noop = () => undefined;

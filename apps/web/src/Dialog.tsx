import { createContext, use, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { around, CONTROLS, focusOn, settle, trigger } from "./focus.ts";
import { isShown } from "./overlay.ts";
import { Contained, marked } from "./Popover.tsx";
import { isTouch, takesTyping } from "./touch.ts";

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
 * Modal built on <dialog>: the browser traps focus. It opens on the control marked `data-autofocus`, else on its first
 * field or other control, and closing it by any way (Escape, ×, Cancel, saving) gives focus back to what opened it. `returnFocus` finds
 * another element for that, for a dialog opened from something that is gone by then (a menu item, a popover). When the opener
 * is gone too, focus goes to the nearest heading (`focusAfter`). With `bare`, the dialog draws no heading or close button of
 * its own (the content brings them) and `title` is its accessible name.
 */
export function Dialog({ title, children, onClose, className, bare = false, returnFocus }: {
  title: string; children: ReactNode; onClose: () => void; className?: string; bare?: boolean; returnFocus?: (() => Element | null | undefined) | undefined;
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
    onCancel={(event) => { event.preventDefault(); onClose(); }}>
    {!bare && <header className="dialog-head">
      <h2 id={heading}>{title}</h2>
      <button type="button" className="quiet dialog-close" onClick={onClose} aria-label="Close">×</button>
    </header>}
    <Close value={onClose}><Contained>{children}</Contained></Close>
  </dialog>;
}

/**
 * The last row of a dialog: its action (`children`), then a Cancel that closes the dialog. With `safe`, for something that
 * cannot be undone, the dialog opens on Cancel, so a stray Enter does nothing. `cancel` names it where nothing is cancelled.
 */
export function DialogActions({ children, cancel = "Cancel", safe = false }: { children?: ReactNode; cancel?: string; safe?: boolean }) {
  const close = use(Close);
  return <div className="actions dialog-actions">
    {children}
    <button type="button" className="secondary" data-autofocus={safe || undefined} onClick={close}>{cancel}</button>
  </div>;
}

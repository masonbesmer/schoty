import { useEffect, useId, useRef, type ReactNode } from "react";
import { Contained } from "./Popover.tsx";
import { isTouch, takesTyping } from "./touch.ts";

/**
 * Modal built on <dialog>: the browser traps focus and restores it on close. With `bare`, the dialog draws no heading
 * or close button of its own (the content brings them) and `title` is its accessible name.
 */
export function Dialog({ title, children, onClose, className, bare = false }: {
  title: string; children: ReactNode; onClose: () => void; className?: string; bare?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    // showModal focuses the first control; prefer the field the dialog marks (not one inside a closed popover).
    const marked = dialog.querySelector<HTMLElement>("[data-autofocus]:not(.popover *)");
    // On a touch screen a text field is not focused on open: that raises the keyboard and iOS zooms to it. The dialog
    // takes focus instead (focus is still trapped and returns on close); the user taps the field to type.
    if (isTouch() && (takesTyping(marked ?? document.activeElement) || takesTyping(document.activeElement))) {
      (document.activeElement as HTMLElement | null)?.blur();
      dialog.focus();
    } else marked?.focus();
    return () => { dialog.close(); };
  }, []);
  return <dialog ref={ref} tabIndex={-1} className={className ? `dialog ${className}` : "dialog"} {...(bare ? { "aria-label": title } : { "aria-labelledby": heading })}
    onCancel={(event) => { event.preventDefault(); onClose(); }}>
    {!bare && <header className="dialog-head">
      <h2 id={heading}>{title}</h2>
      <button type="button" className="quiet" onClick={onClose} aria-label="Close">×</button>
    </header>}
    <Contained>{children}</Contained>
  </dialog>;
}

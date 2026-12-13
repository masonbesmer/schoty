import { useEffect, useId, useRef, type ReactNode } from "react";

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
    dialog.querySelector<HTMLElement>("[data-autofocus]:not(.popover *)")?.focus();
    return () => { dialog.close(); };
  }, []);
  return <dialog ref={ref} className={className ? `dialog ${className}` : "dialog"} {...(bare ? { "aria-label": title } : { "aria-labelledby": heading })}
    onCancel={(event) => { event.preventDefault(); onClose(); }}>
    {!bare && <header className="dialog-head">
      <h2 id={heading}>{title}</h2>
      <button type="button" className="quiet" onClick={onClose} aria-label="Close">×</button>
    </header>}
    {children}
  </dialog>;
}

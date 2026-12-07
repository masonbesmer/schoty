import { useEffect, useId, useRef, type ReactNode } from "react";

/** Modal built on <dialog>: the browser traps focus and restores it on close. */
export function Dialog({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    // showModal focuses the first control; prefer the field the dialog marks.
    dialog.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    return () => { dialog.close(); };
  }, []);
  return <dialog ref={ref} className="dialog" aria-labelledby={heading} onCancel={(event) => { event.preventDefault(); onClose(); }}>
    <header className="dialog-head">
      <h2 id={heading}>{title}</h2>
      <button type="button" className="quiet" onClick={onClose} aria-label="Close">×</button>
    </header>
    {children}
  </dialog>;
}

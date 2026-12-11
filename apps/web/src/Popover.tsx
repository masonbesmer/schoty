import { useEffect, useId, useRef, type ReactNode, type RefObject } from "react";

/** Places a popover under its anchor; popovers sit in the top layer, fixed to the viewport. */
function place(popover: HTMLElement, anchor: HTMLElement | null, clamp: boolean) {
  if (!anchor) return;
  const rect = anchor.getBoundingClientRect();
  popover.style.inset = "auto";
  popover.style.top = `${String(rect.bottom + 4)}px`;
  popover.style.left = `${String(Math.max(8, clamp ? Math.min(rect.left, innerWidth - popover.offsetWidth - 8) : rect.left))}px`;
  // Too tall to fit below: above the anchor, else as low as it fits.
  if (clamp && rect.bottom + 4 + popover.offsetHeight > innerHeight - 8) {
    const above = rect.top - 4 - popover.offsetHeight;
    popover.style.top = `${String(above >= 8 ? above : Math.max(8, innerHeight - popover.offsetHeight - 8))}px`;
  }
}

export function Popover({ id, anchor, label, open, onClosed, children }: {
  id: string; anchor: RefObject<HTMLElement | null>; label: string; open?: boolean | undefined; onClosed?: (() => void) | undefined; children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const closed = useRef(onClosed);
  useEffect(() => { closed.current = onClosed; });
  useEffect(() => {
    const popover = ref.current;
    if (!popover) return;
    // beforetoggle places it before it shows; toggle (async) keeps it on screen and focuses
    // its first field, unless focus already moved inside.
    const before = (event: Event) => { if ((event as ToggleEvent).newState === "open") place(popover, anchor.current, false); };
    const toggle = (event: Event) => {
      if ((event as ToggleEvent).newState === "open") {
        place(popover, anchor.current, true);
        if (!popover.contains(document.activeElement)) (popover.querySelector<HTMLElement>("[data-autofocus], input, select") ?? popover.querySelector("button"))?.focus();
      } else {
        // A popover opened from a chip that was just replaced has no invoker to return focus to.
        if (!document.activeElement || document.activeElement === document.body) anchor.current?.focus();
        closed.current?.();
      }
    };
    popover.addEventListener("beforetoggle", before);
    popover.addEventListener("toggle", toggle);
    return () => { popover.removeEventListener("beforetoggle", before); popover.removeEventListener("toggle", toggle); };
  }, [anchor]);
  useEffect(() => { if (open && !ref.current?.matches(":popover-open")) ref.current?.showPopover(); }, [open]);
  return <div ref={ref} id={id} popover="auto" className="popover" role="dialog" aria-label={label}>{children}</div>;
}

/** The "View options" button of a view's toolbar (ADR 0084): sort, grouping and display properties in one popover. */
export function ViewOptions({ children }: { children: ReactNode }) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  return <>
    <button ref={button} type="button" className="secondary" popoverTarget={`${id}-options`}>View options</button>
    <Popover id={`${id}-options`} anchor={button} label="View options"><div className="view-options">{children}</div></Popover>
  </>;
}

import { useEffect, useId, useRef, type ReactNode, type RefObject } from "react";
import { isTouch, takesTyping } from "./touch.ts";

/** How a popover sits by its anchor: `gap` pixels under it, or (`over`) on the top edge of the anchor's dialog or issue view, centred on it. */
export type Placement = { gap?: number; over?: boolean };

/** Places a popover under its anchor; popovers sit in the top layer, fixed to the viewport. */
function place(popover: HTMLElement, anchor: HTMLElement | null, clamp: boolean, { gap = 4, over = false }: Placement = {}) {
  if (!anchor) return;
  const rect = (over ? anchor.closest("dialog, .issue-view") ?? anchor : anchor).getBoundingClientRect();
  const top = over ? rect.top : rect.bottom + gap;
  const left = over ? rect.left + (rect.width - popover.offsetWidth) / 2 : rect.left;
  popover.style.inset = "auto";
  popover.style.top = `${String(top)}px`;
  popover.style.left = `${String(Math.max(8, clamp ? Math.min(left, innerWidth - popover.offsetWidth - 8) : left))}px`;
  // Too tall to fit below: above the anchor, else as low as it fits.
  if (clamp && top + popover.offsetHeight > innerHeight - 8) {
    const above = over ? innerHeight - 8 - popover.offsetHeight : rect.top - gap - popover.offsetHeight;
    popover.style.top = `${String(above >= 8 ? above : Math.max(8, innerHeight - popover.offsetHeight - 8))}px`;
  }
}

export function Popover({ id, anchor, label, open, onClosed, children, className, placement }: {
  id: string; anchor: RefObject<HTMLElement | null>; label: string; open?: boolean | undefined; onClosed?: (() => void) | undefined; children: ReactNode;
  className?: string | undefined; placement?: Placement | undefined;
}) {
  const where = useRef(placement);
  useEffect(() => { where.current = placement; });
  const ref = useRef<HTMLDivElement>(null);
  const closed = useRef(onClosed);
  useEffect(() => { closed.current = onClosed; });
  useEffect(() => {
    const popover = ref.current;
    if (!popover) return;
    // beforetoggle places it before it shows; toggle (async) keeps it on screen and focuses
    // its first field, unless focus already moved inside.
    const before = (event: Event) => { if ((event as ToggleEvent).newState === "open") place(popover, anchor.current, false, where.current); };
    const toggle = (event: Event) => {
      if ((event as ToggleEvent).newState === "open") {
        place(popover, anchor.current, true, where.current);
        if (!popover.contains(document.activeElement)) {
          const first = popover.querySelector<HTMLElement>("[data-autofocus], input, select") ?? popover.querySelector("button");
          // On a touch screen a search field is not focused on open (no keyboard, no iOS zoom); the popover is.
          if (isTouch() && takesTyping(first)) { popover.tabIndex = -1; popover.focus({ preventScroll: true }); }
          else first?.focus();
        }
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
  return <div ref={ref} id={id} popover="auto" className={className ? `popover ${className}` : "popover"} role="dialog" aria-label={label}>{children}</div>;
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

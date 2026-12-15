import { Component, useEffect, useRef, type ReactNode, type RefObject } from "react";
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
  if (!clamp) return;
  // Too tall to fit below: above the anchor, else as low as it fits. Never above the window's top edge: the
  // dialog or issue view it sits over may have scrolled up out of view (stacked issue view on a phone, A15-1),
  // and a popover taller than the window starts at the top and scrolls inside (its max-height).
  let y = top;
  if (y + popover.offsetHeight > innerHeight - 8) {
    const above = over ? innerHeight - 8 - popover.offsetHeight : rect.top - gap - popover.offsetHeight;
    y = above >= 8 ? above : innerHeight - popover.offsetHeight - 8;
  }
  popover.style.top = `${String(Math.max(8, y))}px`;
}

/**
 * Keeps a fault in one popover or dialog to itself (A04-1): without it a render error anywhere unmounts the whole app.
 * The fallback says so in place; a popover tries again when it is next opened (`reset`), a dialog when reopened.
 */
export class Contained extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  reset() { if (this.state.failed) this.setState({ failed: false }); }
  override render() {
    return this.state.failed ? <p className="notice error" role="alert">This could not be shown. Close it and try again, or reload the page.</p> : this.props.children;
  }
}

export function Popover({ id, anchor, label, open, onClosed, children, className, placement }: {
  id: string; anchor: RefObject<HTMLElement | null>; label: string; open?: boolean | undefined; onClosed?: (() => void) | undefined; children: ReactNode;
  className?: string | undefined; placement?: Placement | undefined;
}) {
  const where = useRef(placement);
  useEffect(() => { where.current = placement; });
  const ref = useRef<HTMLDivElement>(null);
  const contained = useRef<Contained>(null);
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
        contained.current?.reset();
      }
    };
    popover.addEventListener("beforetoggle", before);
    popover.addEventListener("toggle", toggle);
    return () => { popover.removeEventListener("beforetoggle", before); popover.removeEventListener("toggle", toggle); };
  }, [anchor]);
  useEffect(() => { if (open && !ref.current?.matches(":popover-open")) ref.current?.showPopover(); }, [open]);
  return <div ref={ref} id={id} popover="auto" className={className ? `popover ${className}` : "popover"} role="dialog" aria-label={label}><Contained ref={contained}>{children}</Contained></div>;
}

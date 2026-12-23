import { Component, useEffect, useRef, type ReactNode, type RefObject } from "react";
import { CONTROLS, focusAfter } from "./focus.ts";
import { fit, holdSlivers, isShown, onResize, visibleArea } from "./overlay.ts";
import { isTouch, takesTyping } from "./touch.ts";

/** How a popover sits by its anchor: `gap` pixels under it, or (`over`) on the top edge of the anchor's dialog or issue view, centred on it. */
export type Placement = { gap?: number; over?: boolean };

/**
 * Places a popover under its anchor; popovers sit in the top layer, fixed to the viewport. With `clamp` it stays in the visible
 * part of the window, clear of a notch and the on-screen keyboard.
 */
function place(popover: HTMLElement, anchor: HTMLElement | null, clamp: boolean, { gap = 4, over = false }: Placement = {}) {
  if (!anchor) return;
  const rect = (over ? anchor.closest("dialog, .issue-view") ?? anchor : anchor).getBoundingClientRect();
  const area = visibleArea();
  const top = over ? rect.top : rect.bottom + gap;
  const left = over ? rect.left + (rect.width - popover.offsetWidth) / 2 : rect.left;
  popover.style.inset = "auto";
  popover.style.top = `${String(top)}px`;
  popover.style.left = `${String(clamp ? fit(left, popover.offsetWidth, area.left + 8, area.right - 8) : Math.max(area.left + 8, left))}px`;
  if (!clamp) return;
  // Too tall to fit below: above the anchor, else as low as it fits. Never above the window's top edge: the
  // dialog or issue view it sits over may have scrolled up out of view (stacked issue view on a phone, A15-1),
  // and a popover taller than the window starts at the top and scrolls inside (its max-height).
  const above = rect.top - gap - popover.offsetHeight;
  const y = !over && top + popover.offsetHeight > area.bottom - 8 && above >= area.top + 8 ? above : top;
  popover.style.top = `${String(fit(y, popover.offsetHeight, area.top + 8, area.bottom - 8))}px`;
}

/** The control marked `data-autofocus`, or the first one in a part marked so (a custom field and its label). */
export function marked(root: HTMLElement, skip = ""): HTMLElement | undefined {
  const usable = (item: HTMLElement) => !item.matches(`:disabled${skip}`);
  return [...root.querySelectorAll<HTMLElement>("[data-autofocus]")].flatMap((item) => item.matches(CONTROLS) ? [item]
    : [...item.querySelectorAll<HTMLElement>("input, select, textarea"), ...item.querySelectorAll<HTMLElement>(CONTROLS)]).find(usable);
}

/** The control a popover opens on: the one it marks, else its first field, else its first button. */
const first = (popover: HTMLElement) => marked(popover)
  ?? popover.querySelector<HTMLElement>("input:not(:disabled), select:not(:disabled)") ?? popover.querySelector<HTMLElement>("button:not(:disabled)");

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

/**
 * A popover under its anchor button (`popoverTarget={id}`). It opens on the control marked `data-autofocus` (else the first
 * field, else the first button), stays in view when the window or its content changes size, and closes when Tab takes focus past its last
 * or before its first control: it covers what follows its anchor, so that would otherwise be focused unseen (P16-001).
 * Escape, a press outside and picking a value close it too; focus then goes back to the anchor.
 */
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
    let stop: (() => void) | undefined;
    let release: (() => void) | undefined;
    const settle = () => { release?.(); place(popover, anchor.current, true, where.current); release = holdSlivers(popover, anchor.current); };
    const watch = () => {
      const left = (event: FocusEvent) => {
        const target = event.target as Element;
        if (popover.contains(target) || anchor.current?.contains(target)) return;
        // A menu, dialog or popover opened from this one belongs to it.
        const layer = target.closest("dialog, .menu, [popover]");
        if (!layer || layer.contains(popover)) popover.hidePopover();
      };
      document.addEventListener("focusin", left);
      const resized = onResize(() => {
        // The layout for the new size may not draw the anchor at all.
        if (isShown(anchor.current)) settle(); else { popover.hidePopover(); focusAfter(); }
      });
      // Content that changes for a wider or taller one (a list for a form) is placed again too.
      const grown = new ResizeObserver(() => { if (isShown(anchor.current)) settle(); });
      grown.observe(popover);
      return () => { document.removeEventListener("focusin", left); resized(); grown.disconnect(); };
    };
    const before = (event: Event) => { if ((event as ToggleEvent).newState === "open") place(popover, anchor.current, false, where.current); };
    const toggle = (event: Event) => {
      if ((event as ToggleEvent).newState === "open") {
        settle();
        if (!popover.contains(document.activeElement)) {
          const control = first(popover);
          // On a touch screen a search field is not focused on open (no keyboard, no iOS zoom); the popover is.
          if (isTouch() && takesTyping(control)) { popover.tabIndex = -1; popover.focus({ preventScroll: true }); }
          else {
            control?.focus();
            // In a popover that scrolls, the field's label comes into view with it.
            control?.closest(".field, .picker, fieldset")?.scrollIntoView({ block: "nearest" });
          }
        }
        stop?.();
        stop = watch();
      } else {
        stop?.();
        release?.();
        // A popover opened from a chip that was just replaced has no invoker to return focus to.
        if (!document.activeElement || document.activeElement === document.body) anchor.current?.focus();
        closed.current?.();
        contained.current?.reset();
      }
    };
    popover.addEventListener("beforetoggle", before);
    popover.addEventListener("toggle", toggle);
    return () => { popover.removeEventListener("beforetoggle", before); popover.removeEventListener("toggle", toggle); stop?.(); release?.(); };
  }, [anchor]);
  useEffect(() => { if (open && !ref.current?.matches(":popover-open")) ref.current?.showPopover(); }, [open]);
  return <div ref={ref} id={id} popover="auto" className={className ? `popover ${className}` : "popover"} role="dialog" aria-label={label}><Contained ref={contained}>{children}</Contained></div>;
}

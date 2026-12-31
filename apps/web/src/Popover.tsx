import { Component, useEffect, useRef, type ReactNode, type RefObject } from "react";
import { CONTROLS, focusAfter } from "./focus.ts";
import { fit, holdSlivers, isShown, onResize, visibleArea } from "./overlay.ts";
import { isTouch, takesTyping } from "./touch.ts";

/**
 * How a popover sits by its anchor: `gap` pixels under it, from the anchor's start edge or (`align: "end"`) ending at its
 * end edge, for a button at the right end of a row or column; or (`over`) on the top edge of the anchor's dialog or issue
 * view, centred on it.
 */
export type Placement = { gap?: number; over?: boolean; align?: "end" | undefined };

/**
 * Places a popover under its anchor; popovers sit in the top layer, fixed to the viewport. With `clamp` it stays in the visible
 * part of the window, clear of a notch and the on-screen keyboard.
 */
function place(popover: HTMLElement, anchor: HTMLElement | null, clamp: boolean, { gap = 4, over = false, align }: Placement = {}) {
  if (!anchor) return;
  const rect = (over ? anchor.closest("dialog, .issue-view") ?? anchor : anchor).getBoundingClientRect();
  const area = visibleArea();
  const width = popover.offsetWidth;
  const height = popover.offsetHeight;
  const top = over ? rect.top : rect.bottom + gap;
  const left = over ? rect.left + (rect.width - width) / 2 : align === "end" ? rect.right - width : rect.left;
  popover.style.inset = "auto";
  popover.style.top = `${String(top)}px`;
  popover.style.left = `${String(clamp ? fit(left, width, area.left + 8, area.right - 8) : Math.max(area.left + 8, left))}px`;
  if (!clamp) return;
  // Too tall to fit below: above the anchor. Fits neither way (a short window, a phone on its side): beside the anchor
  // where there is room, so it does not cover what opened it; else as low as it fits. Never above the window's top
  // edge: the dialog or issue view it sits over may have scrolled up out of view (stacked issue view on a phone, A15-1),
  // and a popover taller than the window starts at the top and scrolls inside (its max-height).
  let y = top;
  if (!over && top + height > area.bottom - 8) {
    const above = rect.top - gap - height;
    const before = rect.left - gap - width;
    const after = rect.right + gap;
    if (above >= area.top + 8) y = above;
    else if (before >= area.left + 8 || after + width <= area.right - 8) {
      popover.style.left = `${String(before >= area.left + 8 ? before : after)}px`;
      y = rect.top;
    }
  }
  popover.style.top = `${String(fit(y, height, area.top + 8, area.bottom - 8))}px`;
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
 * `align="end"` opens it from the anchor's end edge (the same as `placement.align`).
 * With a `label` it is a dialog of that name; without one (the list of a `SearchSelect`, whose button says `aria-haspopup="listbox"`
 * and whose listbox carries the name) it is a plain container, so the closed popup never answers to its control's label.
 */
export function Popover({ id, anchor, label, open, onClosed, children, className, placement, align }: {
  id: string; anchor: RefObject<HTMLElement | null>; label?: string | undefined; open?: boolean | undefined; onClosed?: (() => void) | undefined; children: ReactNode;
  className?: string | undefined; placement?: Placement | undefined; align?: "end" | undefined;
}) {
  const where = useRef<Placement | undefined>(undefined);
  useEffect(() => { where.current = align ? { ...placement, align } : placement; });
  const ref = useRef<HTMLDivElement>(null);
  const contained = useRef<Contained>(null);
  const closed = useRef(onClosed);
  useEffect(() => { closed.current = onClosed; });
  useEffect(() => {
    const popover = ref.current;
    if (!popover) return;
    // beforetoggle places it before it shows, when it has no size yet. The size observer then runs in the same frame, after
    // layout and before the first paint, and puts it where it fits: a popover is never seen at one place and then at
    // another. toggle (async) focuses its first field, unless focus already moved inside.
    let stop: (() => void) | undefined;
    let release: (() => void) | undefined;
    const settle = () => { release?.(); place(popover, anchor.current, true, where.current); release = holdSlivers(popover, anchor.current); };
    // Content that changes for a wider or taller one (a list for a form) is placed again too.
    const sized = new ResizeObserver(() => { if (popover.matches(":popover-open") && isShown(anchor.current)) settle(); });
    sized.observe(popover);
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
      return () => { document.removeEventListener("focusin", left); resized(); };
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
    return () => { popover.removeEventListener("beforetoggle", before); popover.removeEventListener("toggle", toggle); sized.disconnect(); stop?.(); release?.(); };
  }, [anchor]);
  useEffect(() => { if (open && !ref.current?.matches(":popover-open")) ref.current?.showPopover(); }, [open]);
  return <div ref={ref} id={id} popover="auto" className={className ? `popover ${className}` : "popover"} role={label === undefined ? undefined : "dialog"} aria-label={label}><Contained ref={contained}>{children}</Contained></div>;
}

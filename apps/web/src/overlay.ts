/**
 * Keeping menus and popovers on screen. They are fixed to the viewport, so they are placed again when it changes size
 * (a rotated or folded phone, the on-screen keyboard) and stay clear of a notch and the home indicator.
 */
export type Area = { left: number; top: number; right: number; bottom: number };

/** The part of the window that is visible: without the safe-area insets and what the on-screen keyboard covers. */
export function visibleArea(): Area {
  const root = getComputedStyle(document.documentElement);
  const inset = (side: string) => Number.parseFloat(root.getPropertyValue(`--safe-${side}`)) || 0;
  // iOS keeps the layout viewport and shrinks the visual one for the keyboard. A zoomed page also has a smaller visual
  // viewport; there the whole window counts.
  const view = window.visualViewport;
  const shrunk = view && Math.abs(view.scale - 1) < .01 ? view : undefined;
  const top = shrunk?.offsetTop ?? 0;
  return {
    left: inset("left"), top: Math.max(top, inset("top")),
    right: innerWidth - inset("right"), bottom: Math.min(top + (shrunk?.height ?? innerHeight), innerHeight - inset("bottom")),
  };
}

/** `start` moved so that `size` fits between `from` and `to`; what is larger than the room starts at `from`. */
export const fit = (start: number, size: number, from: number, to: number) => Math.max(from, Math.min(start, to - size));

/** Runs `place` when the window or its visible part changes size, and once more after the page has laid itself out again. */
export function onResize(place: () => void): () => void {
  let frame = 0;
  const run = () => { place(); cancelAnimationFrame(frame); frame = requestAnimationFrame(place); };
  addEventListener("resize", run);
  window.visualViewport?.addEventListener("resize", run);
  return () => {
    cancelAnimationFrame(frame);
    removeEventListener("resize", run);
    window.visualViewport?.removeEventListener("resize", run);
  };
}

/** The free strip, across and down, that `over` leaves of `under`; 0 where it covers that side. */
const strips = (under: Area, over: Area) => ({
  across: Math.max(0, over.left - under.left, under.right - over.right), down: Math.max(0, over.top - under.top, under.bottom - over.bottom),
});

/** Whether `over` covers a control in part and leaves less than 24px of it to aim at (WCAG 2.5.8). */
export function sliver(under: Area, over: Area): boolean {
  if (under.right <= over.left || under.left >= over.right || under.bottom <= over.top || under.top >= over.bottom) return false;
  const { across, down } = strips(under, over);
  if (across === 0 && down === 0) return false;
  return !(across >= 24 && under.bottom - under.top >= 24) && !(down >= 24 && under.right - under.left >= 24);
}

/**
 * Turns off the controls of which an open popover leaves only a sliver, so a near miss of the popover does not press one; the
 * press closes the popover, as anywhere else outside it. `keep` is its anchor. Returns what turns them on again.
 */
export function holdSlivers(popover: HTMLElement, keep: Element | null): () => void {
  const box = popover.getBoundingClientRect();
  // The popover's own controls start inside its padding, so a control may also end just inside its edge.
  const inset = 9;
  const inner = { left: box.left + inset, top: box.top + inset, right: box.right - inset, bottom: box.bottom - inset };
  const held = [...(popover.closest("dialog") ?? document).querySelectorAll<HTMLElement>("a[href], button, input:not([type=hidden]), select, textarea")].filter((item) =>
    !item.inert && !keep?.contains(item) && item !== document.activeElement && !popover.contains(item) && isShown(item) && [box, inner].some((over) => sliver(item.getBoundingClientRect(), over)));
  for (const item of held) item.inert = true;
  return () => { for (const item of held) item.inert = false; };
}

/** The element is laid out (not under display: none). */
export const isShown = (element: Element | null | undefined) => Boolean(element?.getClientRects().length);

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

/** The element is laid out (not under display: none). */
export const isShown = (element: Element | null | undefined) => Boolean(element?.getClientRects().length);

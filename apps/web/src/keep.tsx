import { useEffectEvent, useLayoutEffect, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { seen, unseenYet } from "./route.ts";

/** How long the view that was open stays while the next one gets ready; then the next one takes its place with its loader. */
export const HOLD_MS = 350;

/**
 * Keeps the view on screen, whole and in use, until the next one can be painted whole (ADR 0188 §6).
 *
 * - `wanted` is what the address asks for (the route) and `name` which view that is. A new `name` is held back while `hold`:
 *   `shown` is still the former value and `opening` the new name. Any other change of `wanted` is passed on at once.
 * - The hold ends with `show()`, which the next view calls when it is ready (`useReads`, `Staged`), or after HOLD_MS. Then
 *   the next view has to draw its frame with one loader (`<PageLoading held>`), and after it everything in one frame.
 * - Something else asked for meanwhile starts a new hold in place of the first, and takes its entry in the history, so that
 *   Back never leads to a view nobody saw. Going back to the view on screen ends the hold.
 * - Escape calls the opening off (`callOff`), unless an open dialog, menu or popover is using the key.
 * - `pressed` finds what was pressed in the view that stays; it has `data-opening` meanwhile (styles.css).
 * - Scroll, focus and the tab's title are the kept view's until the end: what draws them has to go by `shown`. A part of the
 *   page that reads the route does when it stands in `<PageRoute value={shown}>` (route.ts). The next view takes focus and
 *   names the tab once it is on screen.
 */
export function useKept<T>(wanted: T, name: string | undefined, { hold, pressed, callOff }: {
  hold: boolean; pressed?: (name: string) => Element | undefined; callOff: () => void;
}): { shown: T; opening: string | undefined; show: () => void } {
  const [last, setLast] = useState({ value: wanted, name });
  const opening = hold && name !== last.name ? name : undefined;
  if (opening === undefined && (last.value !== wanted || last.name !== name)) setLast({ value: wanted, name });
  const show = () => { setLast({ value: wanted, name }); };
  const late = useEffectEvent(show);
  const off = useEffectEvent(callOff);
  const find = useEffectEvent((next: string) => pressed?.(next));
  useLayoutEffect(() => {
    if (opening === undefined) { seen(); return; }
    unseenYet();
    // Going forward, the browser puts back the scroll position of the entry it goes to, on the page that is still here.
    const at = scrollY;
    const frame = requestAnimationFrame(() => { if (scrollY !== at) scrollTo(0, at); });
    const mark = find(opening);
    mark?.setAttribute("data-opening", "");
    const timer = setTimeout(late, HOLD_MS);
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.repeat || event.defaultPrevented || document.querySelector("dialog[open], :popover-open:not(.tooltip, .toast), .menu")) return;
      event.preventDefault();
      event.stopPropagation();
      off();
    };
    addEventListener("keydown", escape, true);
    return () => {
      mark?.removeAttribute("data-opening");
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      removeEventListener("keydown", escape, true);
    };
  }, [opening]);
  return { shown: opening === undefined ? wanted : last.value, opening, show };
}

/**
 * A view that gets ready while another one is on screen. Until it is `shown` it is made outside the document: it mounts, and so
 * reads, but nothing of it is styled with the page that is there, found in it or read out. Shown, it stands in `place`, in the
 * same frame. It has to stay in one place of the tree meanwhile (a `key`), or it starts anew. Nothing in it has a size before it
 * is shown: what measures itself does so in a ResizeObserver, which runs before the paint. `host` is what it is made in.
 */
export function Staged({ host, place, shown, children }: { host: HTMLElement; place: RefObject<HTMLElement | null>; shown: boolean; children: ReactNode }) {
  useLayoutEffect(() => {
    if (shown) place.current?.append(host);
    return () => { host.remove(); };
  }, [shown, host, place]);
  return createPortal(children, host);
}

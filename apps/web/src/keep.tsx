import { createContext, memo, use, useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { PageRoute, seen, unseenYet, useRoute } from "./route.ts";
import { landing } from "./settled.ts";

/** How long the view that was open stays while the next one gets ready; then the next one takes its place with its loader. */
export const HOLD_MS = 350;
/** While answers are still coming in it stays a little longer: a loader that shows for a tenth of a second is one more change, not feedback. */
export const HOLD_MAX_MS = 600;
const LANDING_MS = 150;
/** How often that is looked at. Each look is a wait of its own, so a browser busy drawing takes in what has landed before it. */
const LOOK_MS = 50;

/** What lies over the page and takes the keys and presses: open dialogs, menus and popovers. */
const OVERLAYS = "dialog[open], :popover-open:not(.tooltip, .toast), .menu";
/**
 * Whether something was opened from the page since `before` (its overlays then). The shell's own (its menus, New issue by the C
 * key, the palette) stay when the page goes and do not count. A menu hangs in the body: its button says whose it is.
 */
function openedSince(before: ReadonlySet<Element>): boolean {
  const shellMenu = document.querySelector(":is(.navigator, .toolbar) [aria-haspopup='menu'][aria-expanded='true']") !== null;
  return [...document.querySelectorAll(OVERLAYS)].some((overlay) => !before.has(overlay)
    && (overlay.closest("#main-content") !== null || (overlay.closest(".shell") === null && !(shellMenu && overlay.matches(".menu")))));
}

/**
 * Keeps the view on screen, whole and in use, until the next one can be painted whole (ADR 0188 §6).
 *
 * - `wanted` is what the address asks for (the route) and `name` which view that is. A new `name` is held back if `hold` says so
 *   of the value on screen: `shown` is still that one and `opening` the new name. Any other change of `wanted` is passed on at once.
 * - The hold ends with `show()`, which the next view calls when it is ready (`useReads`, `Staged`), or after HOLD_MS
 *   (HOLD_MAX_MS while answers are still coming in). Then
 *   the next view has to draw its frame with one loader (`<PageLoading held>`), and after it everything in one frame.
 * - Something else asked for meanwhile starts a new hold in place of the first, and takes its entry in the history, so that
 *   Back never leads to a view nobody saw. Going back to the view on screen ends the hold.
 * - Escape calls the opening off (`callOff`, with the value on screen; false when it cannot), unless an open dialog, menu or
 *   popover is using the key. So does a dialog, menu or popover opened from the page that stays: it would go or be hidden with
 *   that page, and a hidden dialog still takes every press (REV Y1-C1).
 * - `pressed` finds what was pressed in the view that stays; it has `data-opening` meanwhile (styles.css).
 * - Scroll, focus and the tab's title are the kept view's until the end: what draws them has to go by `shown`. A part of the
 *   page that reads the route does when it stands in `<PageRoute value={shown}>` (route.ts). The next view takes focus and
 *   names the tab once it is on screen.
 */
export function useKept<T>(wanted: T, name: string | undefined, { hold, pressed, callOff }: {
  hold: (from: T) => boolean; pressed?: (name: string) => Element | undefined; callOff?: (shown: T) => boolean;
}): { shown: T; opening: string | undefined; show: () => void } {
  const [last, setLast] = useState({ value: wanted, name });
  const opening = name !== undefined && name !== last.name && hold(last.value) ? name : undefined;
  if (opening === undefined && (last.value !== wanted || last.name !== name)) setLast({ value: wanted, name });
  /** Of this hold: what lay over the page when it began, and whether it was called off (the address follows a moment later). */
  const [own] = useState(() => ({}));
  const held = useRef<{ overlays: ReadonlySet<Element>; off: boolean }>(undefined);
  const cancel = () => {
    if (!held.current || !(callOff?.(last.value) ?? false)) return false;
    held.current.off = true;
    return true;
  };
  const show = () => {
    const now = held.current;
    if (now?.off || (now && openedSince(now.overlays) && cancel())) return;
    setLast({ value: wanted, name });
  };
  const late = useEffectEvent(show), off = useEffectEvent(cancel);
  const find = useEffectEvent((next: string) => pressed?.(next));
  useLayoutEffect(() => {
    if (opening === undefined) { seen(own); return; }
    unseenYet(own);
    // Going forward, the browser puts back the scroll position of the entry it goes to, on the page that is still here.
    const at = scrollY;
    const frame = requestAnimationFrame(() => { if (scrollY !== at) scrollTo(0, at); });
    const mark = find(opening);
    mark?.setAttribute("data-opening", "");
    held.current = { overlays: new Set(document.querySelectorAll(OVERLAYS)), off: false };
    // Counted in looks and not in time: a browser that was busy for all of it gets to draw what it has.
    let waited = HOLD_MS - LOOK_MS;
    const look = () => {
      if (waited < HOLD_MS || (waited < HOLD_MAX_MS && landing(LANDING_MS))) timer = setTimeout(look, LOOK_MS);
      else late();
      waited += LOOK_MS;
    };
    let timer = setTimeout(look, waited);
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.repeat || event.defaultPrevented || document.querySelector(OVERLAYS)) return;
      if (held.current?.off || !off()) return;
      event.preventDefault();
      event.stopPropagation();
    };
    addEventListener("keydown", escape, true);
    return () => {
      held.current = undefined;
      mark?.removeAttribute("data-opening");
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      removeEventListener("keydown", escape, true);
    };
  }, [opening, own]);
  useLayoutEffect(() => () => { seen(own); }, [own]);
  return { shown: opening === undefined ? wanted : last.value, opening, show };
}

/**
 * Whether the page this is a part of is on screen: false while it gets ready outside the document. There nothing has a size, no
 * element is found by its id and nothing takes focus, so an effect that measures, scrolls or focuses when its part is first drawn
 * has this among its dependencies. True where nothing is held.
 */
export const OnScreen = createContext(true);
export const useOnScreen = () => use(OnScreen);

/** What has to look at the size of many parts at once when a page comes on screen: it hears of it here, and the parts are not drawn again for it. */
export const placed = new Set<() => void>();

/** Puts `host` in its place. Its own part, before what is in `host`: effects run in this order, so what measures itself there finds its size. */
function Placed({ host, place, shown }: { host: HTMLElement; place: RefObject<HTMLElement | null>; shown: boolean }) {
  useLayoutEffect(() => {
    if (shown) place.current?.append(host);
    return () => { host.remove(); };
  }, [shown, host, place]);
  return null;
}

/**
 * A view that gets ready while another one is on screen. Until it is `shown` it is made outside the document: it mounts, and so
 * reads, but nothing of it is styled with the page that is there, found in it or read out. Shown, it stands in `place`, in the
 * same frame. It has to stay in one place of the tree meanwhile (a `key`), or it starts anew. Nothing in it has a size before it
 * is shown: what measures itself does so in a ResizeObserver, which runs before the paint, or by `useOnScreen`. `host` is what it is made in.
 */
export function Staged({ host, place, shown, children }: { host: HTMLElement; place: RefObject<HTMLElement | null>; shown: boolean; children: ReactNode }) {
  useLayoutEffect(() => { if (shown) for (const look of placed) look(); }, [shown]);
  return <><Placed host={host} place={place} shown={shown} />{createPortal(<OnScreen value={shown}>{children}</OnScreen>, host)}</>;
}

/** What stays in a page that waits for other rows: they fade (styles.css), and take neither a press nor the keyboard. */
const STILL = ".issue-list, .issues, .empty-state, .board, .board-foot, .feed-groups, .feed-page > .feed-group, .bulk-bar, [data-load-more]";
/**
 * For the element around a list: while it `waits` for the rows of another sort, filter or mode, the ones that are there are inert.
 * A key on one would act on what the choice just made replaces, and take that choice back with the old route (Y3-C5). Focus that was
 * in them comes back if they do.
 */
export function useStill(waits: boolean) {
  const box = useRef<HTMLElement & HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!waits) return undefined;
    const had = document.activeElement;
    const still = [...box.current?.querySelectorAll<HTMLElement>(STILL) ?? []].filter((part) => !part.inert);
    for (const part of still) part.inert = true;
    return () => {
      for (const part of still) part.inert = false;
      if (had instanceof HTMLElement && had.isConnected && document.activeElement === document.body && still.some((part) => part.contains(had))) had.focus({ preventScroll: true });
    };
  }, [waits]);
  return { ref: box, "data-waits-new": waits || undefined };
}

const Kept = memo(function Kept({ children }: { ready: boolean; children: ReactNode }) { return children; }, (_, next) => !next.ready);
/**
 * A part of a page that stays as it was drawn last while what it is asked for now is read (a sort, a filter, a mode): it takes
 * what it is given, the route too, only when that is `ready`. So the old rows go in the frame the new ones come, and are not drawn
 * again for a choice they do not show (ADR 0188 §11). The page around it says that it waits (`data-waits-new`, styles.css).
 */
export function Stays({ ready, children }: { ready: boolean; children: ReactNode }) {
  const live = useRoute();
  const [route, setRoute] = useState(live);
  if (ready && route !== live) setRoute(live);
  return <PageRoute value={ready ? live : route}><Kept ready={ready}>{children}</Kept></PageRoute>;
}

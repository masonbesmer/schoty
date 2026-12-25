/** How long a wait runs before its loader shows, so a quick answer never flashes one (ADR 0164 §7). */
export const LOADER_DELAY = 150;

/**
 * One wait shows one loader (ADR 0185). A page load passes through a chain of loaders that sit in different places of the
 * page (the first paint, the app, the workspace, a lazy page, the page's own data), and React cannot keep one element across
 * them. So the delay before a loader shows counts from the start of the wait, not again from each loader that takes over.
 * `started`: when the wait began, when a loader is showing already.
 */
export function waitClock(started?: number) {
  let since = started;
  let showing = 0;
  return {
    /** A loader appears: how long until it shows, in ms. Below 0 it has shown that long already. `waited`: how long a new wait has run without one. */
    begin(now: number, waited = 0) {
      since ??= now - waited;
      showing++;
      return Math.round(since + LOADER_DELAY - now);
    },
    end() { showing--; },
    /** A frame is drawn: without a loader in it the wait is over, and the next loader starts a new one. */
    frame() { if (showing === 0) since = undefined; },
  };
}

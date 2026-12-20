import { useSyncExternalStore } from "react";

/** Whether a media query matches, kept in step with the window (a resize, a rotation, a foldable unfolding). */
export function useMedia(query: string) {
  return useSyncExternalStore((change) => {
    const list = matchMedia(query);
    list.addEventListener("change", change);
    return () => { list.removeEventListener("change", change); };
  }, () => matchMedia(query).matches);
}

/**
 * The column in view on a board swiped one column at a time: the one whose start is nearest the snap line. `starts` are
 * each column's start minus the snap line, in pixels. At the end of the scroll range the last column cannot reach the
 * line, but it is still the nearest one, so it counts as in view. Returns -1 for a board without columns.
 */
export function nearestColumn(starts: readonly number[]) {
  let best = -1;
  starts.forEach((start, at) => { if (best < 0 || Math.abs(start) < Math.abs(starts[best] ?? 0)) best = at; });
  return best;
}

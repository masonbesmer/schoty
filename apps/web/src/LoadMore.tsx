import { useLayoutEffect, useRef, type ReactNode } from "react";
import { announce } from "./announce.tsx";
import { firstLoaded, focusNext } from "./focus.ts";

/**
 * How many a "Show n more" brings from a server's `total` (ADR 0210): what is left, at most a page; undefined without a total
 * (an older server), so the button says "Load more" and guesses nothing.
 */
export const remaining = (total: number | undefined, shown: number, page: number): number | undefined =>
  total === undefined ? undefined : Math.min(page, Math.max(0, total - shown));

/**
 * "Load more" under a paged list. The button stays focusable while its page loads (a disabled one would drop keyboard focus
 * on the page body), then focus moves to the first item it loaded, since the button may be gone by then (docs/06, P04-007).
 * Where the page's items went into groups all over the list, the reader keeps their place instead, focus goes on from there
 * and a message says how many came (R02b-17).
 * `rows` is a selector for what takes focus in each item, usually its link. Render it always: it draws nothing on the last page.
 */
export function LoadMore({ query, rows, className = "secondary", children, left }: {
  query: { hasNextPage: boolean; isFetchingNextPage: boolean; fetchNextPage: () => unknown }; rows: string; className?: string; children?: ReactNode;
  /** How many are not shown yet, when the server says: the button then says so ("Show 25 more"), so the list visibly goes on (Zeigarnik). */
  left?: number | undefined;
}) {
  const busy = query.isFetchingNextPage;
  const next = useRef<(() => void) | undefined>(undefined);
  const was = useRef(false);
  // Before the rows are painted, so a list that grew above the reader never shows at the wrong place.
  useLayoutEffect(() => {
    if (was.current && !busy) { next.current?.(); next.current = undefined; }
    was.current = busy;
  }, [busy]);
  if (!query.hasNextPage) return null;
  return <button type="button" className={className} data-load-more="" aria-disabled={busy || undefined} aria-busy={busy || undefined} onClick={() => {
    if (busy) return;
    const found = () => [...document.querySelectorAll(rows)];
    const before = found();
    const last = before.at(-1);
    // Where the last row stands on the page; scrolling meanwhile does not change it.
    const placed = last && last.getBoundingClientRect().top + scrollY;
    const focus = focusNext(() => firstLoaded(before, found()).row);
    next.current = () => {
      const { spread, count } = firstLoaded(before, found());
      if (spread && last && placed !== undefined) {
        // The browser's own scroll anchoring would move the page a second time.
        const { style } = document.documentElement;
        style.overflowAnchor = "none";
        scrollBy({ top: last.getBoundingClientRect().top + scrollY - placed, behavior: "instant" });
        requestAnimationFrame(() => { style.overflowAnchor = ""; });
        announce(`Loaded ${String(count)} more, each in its group.`);
      }
      focus();
    };
    query.fetchNextPage();
  }}>{children ?? (left ? `Show ${String(left)} more` : "Load more")}</button>;
}

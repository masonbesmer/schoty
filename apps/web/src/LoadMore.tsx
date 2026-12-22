import { useEffect, useRef, type ReactNode } from "react";
import { focusNext } from "./focus.ts";

/**
 * "Load more" under a paged list. The button stays focusable while its page loads (a disabled one would drop keyboard focus
 * on the page body), then focus moves to the first item it loaded, since the button may be gone by then (docs/06, P04-007).
 * `rows` is a selector for what takes focus in each item, usually its link. Render it always: it draws nothing on the last page.
 */
export function LoadMore({ query, rows, className = "secondary", children = "Load more" }: {
  query: { hasNextPage: boolean; isFetchingNextPage: boolean; fetchNextPage: () => unknown }; rows: string; className?: string; children?: ReactNode;
}) {
  const busy = query.isFetchingNextPage;
  const next = useRef<(() => void) | undefined>(undefined);
  const was = useRef(false);
  useEffect(() => {
    if (was.current && !busy) { next.current?.(); next.current = undefined; }
    was.current = busy;
  }, [busy]);
  if (!query.hasNextPage) return null;
  return <button type="button" className={className} aria-disabled={busy || undefined} aria-busy={busy || undefined} onClick={() => {
    if (busy) return;
    const had = new Set(document.querySelectorAll(rows));
    next.current = focusNext(() => [...document.querySelectorAll(rows)].find((row) => !had.has(row)));
    query.fetchNextPage();
  }}>{children}</button>;
}

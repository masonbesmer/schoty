import { useEffect } from "react";

/**
 * Names the browser tab after the page, so tabs, history and the window list tell pages apart (P02-006, WCAG 2.4.2).
 * Undefined leaves the title to a part of the page that knows it better (an open issue, a dashboard).
 */
export function useTitle(page: string | undefined) {
  useEffect(() => { if (page !== undefined) document.title = page ? `${page} · Schoty` : "Schoty"; }, [page]);
}

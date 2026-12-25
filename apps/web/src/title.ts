import { useEffect } from "react";
import { say } from "./announce.tsx";
import { useOnScreen } from "./keep.tsx";

/**
 * Whether a title is the name of another page than the one this tab loaded: a screen reader reads that first one by itself,
 * also when it gets more precise ("Dashboard", then the dashboard's name), and says nothing when the app moves on by itself.
 */
export function movedOn() {
  let loaded: string | undefined;
  let moved = false;
  return (page: string, address: string) => {
    if (!page) return false;
    loaded ??= address;
    moved ||= address !== loaded;
    return moved;
  };
}
const isElsewhere = movedOn();

/**
 * Names the browser tab after the page, so tabs, history and the window list tell pages apart (P02-006, WCAG 2.4.2), and
 * says the name of a page the person went to (announce.tsx `say`).
 * Undefined leaves the title to a part of the page that knows it better (an open issue, a dashboard). A page that gets ready
 * while another one is on screen names nothing yet.
 */
export function useTitle(page: string | undefined) {
  const on = useOnScreen();
  useEffect(() => {
    if (page === undefined || !on) return;
    const title = page ? `${page} · Schoty` : "Schoty";
    if (document.title === title) return;
    document.title = title;
    if (isElsewhere(page, location.pathname + location.search)) say(page);
  }, [page, on]);
}

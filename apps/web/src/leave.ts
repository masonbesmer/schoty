import { useLayoutEffect, useRef } from "react";
import { ask } from "./confirm.tsx";
import { guardLeave, type Route } from "./route.ts";
import { holdUnsaved } from "./unsaved.ts";

/** `onLeave` drops the edits where the page itself stays. */
type Question = { title: string; detail: string; action?: string; onLeave?: () => void };

/**
 * Asks before edits held only on this page are lost: on following a link, Back, reloading and signing out. `stays` says
 * which places keep the page, and the edits with it. `question` may depend on the place.
 */
export function useLeaveGuard(dirty: boolean, question: Question | ((to: Route) => Question), stays: (to: Route) => boolean) {
  const now = useRef({ question, stays });
  // In the commit, not after the paint: a click that leaves right after the change that made the page dirty (a select, then a
  // mode link) must already meet the guard and its current words; passive effects can run after that click is handled.
  useLayoutEffect(() => { now.current = { question, stays }; });
  useLayoutEffect(() => {
    if (!dirty) return undefined;
    const release = holdUnsaved(() => true);
    const unguard = guardLeave((to, leave) => {
      if (now.current.stays(to)) return false;
      const { question } = now.current;
      const { onLeave, ...text } = typeof question === "function" ? question(to) : question;
      ask({ action: "Discard and leave", ...text }, () => { onLeave?.(); leave(); });
      return true;
    });
    return () => { release(); unguard(); };
  }, [dirty]);
}

import { useEffect, useRef } from "react";
import { ask } from "./confirm.tsx";
import { guardLeave, type Route } from "./route.ts";
import { holdUnsaved } from "./unsaved.ts";

/**
 * Asks before edits held only on this page are lost: on following a link, Back, reloading and signing out. `stays` says
 * which places keep the page, and the edits with it.
 */
export function useLeaveGuard(dirty: boolean, question: { title: string; detail: string }, stays: (to: Route) => boolean) {
  const now = useRef({ question, stays });
  useEffect(() => { now.current = { question, stays }; });
  useEffect(() => {
    if (!dirty) return undefined;
    const release = holdUnsaved(() => true);
    const unguard = guardLeave((to, leave) => {
      if (now.current.stays(to)) return false;
      ask({ ...now.current.question, action: "Discard and leave" }, leave);
      return true;
    });
    return () => { release(); unguard(); };
  }, [dirty]);
}

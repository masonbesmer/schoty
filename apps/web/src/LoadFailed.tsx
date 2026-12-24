import { useEffect, useRef } from "react";
import { message } from "./api.ts";
import { around, settle } from "./focus.ts";
import { Alert } from "./forms.tsx";

/**
 * Data that did not arrive (P04-013): what is missing, why, and a way to ask again. Nothing else in its place may claim an
 * empty list. `what` is a noun phrase with its article ("The issues", "This board", "These cards", "Activity"). The one
 * recipe for every failed read: no bare `Alert`. `inline` is for a part of a page (a lane, a panel section, a dialog):
 * the message and its button share a line where they fit, and it takes no more room than the part it stands in for.
 * When trying again works, the block goes away with the button that has the focus: focus goes to the nearest heading.
 */
export function LoadFailed({ what, error, onRetry, busy = false, inline = false }: { what: string; error: unknown; onRetry: () => unknown; busy?: boolean; inline?: boolean }) {
  const retried = useRef<{ from: HTMLElement; path: Element[]; at: number } | undefined>(undefined);
  useEffect(() => () => {
    const last = retried.current;
    if (last) settle([], last.from, last.path, { since: last.at, began: last.at });
  }, []);
  return <div className={inline ? "load-failed inline" : "load-failed"}>
    <Alert>{`${what} could not be loaded. ${message(error)}`}</Alert>
    <button type="button" className="secondary" aria-disabled={busy || undefined} onClick={(event) => {
      if (busy) return;
      retried.current = { from: event.currentTarget, path: around(event.currentTarget), at: performance.now() };
      onRetry();
    }}>Try again</button>
  </div>;
}

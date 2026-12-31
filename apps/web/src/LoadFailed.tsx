import { useContext, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { message } from "./api.ts";
import { around, settle } from "./focus.ts";
import { Alert } from "./forms.tsx";
import { Loading } from "./loading.tsx";
import { retryInPlace } from "./retry.ts";
import type { Missing } from "./settled.ts";

/** Focus that is on `button` when its block leaves the page goes to the heading of the part it stood in. */
function usePassFocus(button: RefObject<HTMLButtonElement | null>) {
  // Before the block leaves the page: afterwards nothing says that its button had the focus, or what it stood in.
  useLayoutEffect(() => {
    const control = button.current;
    return () => {
      if (!control || document.activeElement !== control) return;
      const now = performance.now();
      settle([], control, around(control), { since: now, began: now });
    };
  }, [button]);
}

/**
 * A failed read in plain words (Laws of UX: peak-end rule, Flow, cognitive bias): what is missing, why, what was kept (`kept`,
 * e.g. "Your filter is kept."), and a way to ask again; never an empty list that pretends nothing is there.
 *
 * Data that did not arrive (P04-013): what is missing, why, and a way to ask again. Nothing else in its place may claim an
 * empty list. `what` is a noun phrase with its article ("The issues", "This board", "These cards", "Activity"). The one
 * recipe for every failed read: no bare `Alert`. `inline` is for a part of a page (a lane, a panel section, a dialog):
 * the message and its button share a line where they fit, and it takes no more room than the part it stands in for.
 *
 * While it tries again the block stays, with its button and the focus on it (`retryInPlace`), and says so. A failure that
 * comes back is read out again. When the data arrives the block goes away; focus that was on its button goes to the heading of
 * the part it stood in, and focus that is anywhere else is left alone.
 */
export function LoadFailed({ what, error, onRetry, busy = false, inline = false, kept }: { what: string; error: unknown; onRetry: () => unknown; busy?: boolean; inline?: boolean; kept?: string | undefined }) {
  const client = useContext(QueryClientContext);
  const button = useRef<HTMLButtonElement>(null);
  // An alert is read when it is put in the page, not when it says the same again: each attempt that ends puts in a new one.
  const [attempt, setAttempt] = useState({ busy, ended: 0 });
  if (attempt.busy !== busy) setAttempt({ busy, ended: attempt.ended + (busy ? 0 : 1) });
  usePassFocus(button);
  return <div className={inline ? "load-failed inline" : "load-failed"}>
    <Alert key={attempt.ended}>{`${what} could not be loaded. ${message(error)}${kept ? ` ${kept}` : ""}`}</Alert>
    <div className="load-failed-again">
      <button ref={button} type="button" className="secondary" aria-disabled={busy || undefined} onClick={() => { if (!busy) retryInPlace(client, onRetry); }}>Try again</button>
      {busy && <Loading inline>Trying again…</Loading>}
    </div>
  </div>;
}

/**
 * Names that could not be read (labels, people, milestones, issue types): the list or board is there and works, so this is one
 * quiet line above it, not an alert. It stays while the names are asked for again, also by a refresh nobody pressed.
 */
export function NamesMissing({ missing }: { missing: Missing | undefined }) {
  return missing && <MissingNote {...missing} />;
}

function MissingNote({ busy, retry }: Missing) {
  const button = useRef<HTMLButtonElement>(null);
  // "Trying again…" is the answer to a press, also of one while a refresh was asking already; a refresh alone says nothing.
  const [asked, setAsked] = useState(false);
  const [ran, setRan] = useState(busy);
  if (ran !== busy) { setRan(busy); if (!busy) setAsked(false); }
  usePassFocus(button);
  return <p className="muted view-note" role="status">Some names could not be loaded. They are left out or shown in general words.{" "}
    <button ref={button} type="button" className="link" aria-disabled={(asked && busy) || undefined} onClick={() => { setAsked(true); if (!busy) void retry(); }}>{asked && busy ? "Trying again…" : "Try again"}</button></p>;
}

import { useQueryClient } from "@tanstack/react-query";
import { createContext, use, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { focusOn } from "./focus.ts";
import { retryInPlace } from "./retry.ts";

/** Whether the parts of an issue are on screen: until they are, one that still reads has nothing to say about it. */
export const PartsDrawn = createContext(false);

/** What a part's line reads of its query. */
export type Read = { isPending: boolean; isError: boolean; isFetching: boolean; fetchStatus: "fetching" | "paused" | "idle"; refetch: () => unknown };

/**
 * The line of a part of an issue whose read had not answered when the issue was drawn without it (ADR 0188 §6). It keeps its one
 * line for the rest of the visit, whatever the answer is, so that nothing below it moves: loading, then a button that shows the
 * part, or that there is none, or that it could not be read. Undefined for a part that was there in time, which draws itself.
 * `what` follows "Loading", "Show" and "No": "sub-issues".
 */
export function useLate(what: string, read: Read, empty: boolean): ReactNode {
  const client = useQueryClient();
  const drawn = use(PartsDrawn);
  const [late, setLate] = useState(false);
  const [asked, setAsked] = useState(false);
  // Decided once, as the issue is drawn: a part that comes to a drawn issue (a new comment, the panel shown again) is not late.
  const [before, setBefore] = useState(drawn);
  if (before !== drawn) {
    setBefore(drawn);
    // One that waits for the connection is not late: it draws itself once there is one (REV Y1-C7).
    if (drawn && read.isPending && read.fetchStatus === "fetching") setLate(true);
  }
  // It landed with nothing in it: what comes later was added since, and draws itself (REV Y1-C4).
  const [bare, setBare] = useState(false);
  if (late && !bare && empty && !read.isPending && !read.isError) setBare(true);
  if (!late || asked || (bare && !empty)) return undefined;
  if (read.isPending) return <p className="part-late" role="status"><span className="spinner" aria-hidden="true" />Loading {what}…</p>;
  if (read.isError) return <p className="part-late" role="status">{what.charAt(0).toUpperCase()}{what.slice(1)} could not be loaded.
    <button type="button" className="link" aria-disabled={read.isFetching || undefined} onClick={() => { if (!read.isFetching) retryInPlace(client, read.refetch); }}>{read.isFetching ? "Trying again…" : "Try again"}</button></p>;
  if (empty) return <p className="part-late muted">No {what} here.</p>;
  return <p className="part-late"><button type="button" className="link" onClick={(event) => {
    const line = event.currentTarget.closest(".part-late");
    const before = line?.previousElementSibling, around = line?.parentElement;
    flushSync(() => { setAsked(true); });
    focusOn(before ? before.nextElementSibling : around?.firstElementChild, { preventScroll: true });
  }}>Show {what}</button></p>;
}

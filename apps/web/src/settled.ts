import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

/** How long an issue's parts stay back when none of their reads answers any more. */
const STALLED_MS = 5000;

/**
 * Whether the first reads of an issue's parts (sub-issues, attachments, links, activity, properties) are in (ADR 0164
 * §8). They are read together; drawn as each one lands, every part pushes those below it down. Reads are matched by
 * what they are about: the issue, its project, or the lists shared by the workspace. Once settled, an issue stays so:
 * later refetches change its parts in place. While reads keep landing the parts wait, however slow the connection is: a
 * limit counted from the start (1.5 s before) let them in one after the other on just the connections where that shows most
 * (ADR 0185 §1). A read that hangs holds the rest back for STALLED_MS after the last one that landed.
 */
export function useSettled(issue: { id: string; projectId: string } | undefined): boolean {
  const client = useQueryClient();
  const [settled, setSettled] = useState<string>();
  const id = issue?.id;
  const project = issue?.projectId;
  // Runs after the parts' own effects, which start their reads.
  useEffect(() => {
    if (!id || !project) return;
    const about = new Set<unknown>([id, project, "assist-providers", "agent-profiles", "people"]);
    const waiting = () => client.isFetching({ predicate: (query) => query.state.status === "pending" && query.queryKey.some((part) => about.has(part)) }) > 0;
    let frame = 0;
    // A read that starts when another lands (the replies of the comments) counts too: the parts must have been drawn with
    // what landed and have asked for the rest, so the answer is taken after two frames without news.
    const check = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => { if (!waiting()) setSettled(id); }); });
    };
    let limit: ReturnType<typeof setTimeout>;
    const wait = () => { clearTimeout(limit); limit = setTimeout(() => { setSettled(id); }, STALLED_MS); };
    const unsubscribe = client.getQueryCache().subscribe((event) => {
      if (event.type === "updated" && (event.action.type === "success" || event.action.type === "error")) wait();
      check();
    });
    wait();
    check();
    return () => { unsubscribe(); cancelAnimationFrame(frame); clearTimeout(limit); };
  }, [client, id, project]);
  return id !== undefined && settled === id;
}

/** How long a page waits for names when one of its lookups does not answer at all: neither with them nor with a failure. */
export const LOOKUP_LIMIT_MS = 8000;

/**
 * Whether each of the lookups named in `waiting` has been waited for LOOKUP_LIMIT_MS. The time of a lookup counts once for as
 * long as the page is there: what else the page is asked for meanwhile does not start it anew (REV3-3).
 */
export function useOverdue(waiting: string[]): boolean {
  const spent = useRef(new Map<string, number>());
  const [over, setOver] = useState<string[]>([]);
  const names = waiting.join("\n");
  useEffect(() => {
    if (!names) return;
    const waited = spent.current, since = Date.now(), waits = names.split("\n");
    const timer = setTimeout(() => { setOver((now) => [...new Set([...now, ...waits])]); }, Math.max(...waits.map((name) => LOOKUP_LIMIT_MS - (waited.get(name) ?? 0))));
    return () => {
      clearTimeout(timer);
      for (const name of waits) waited.set(name, (waited.get(name) ?? 0) + Date.now() - since);
    };
  }, [names]);
  return waiting.length > 0 && waiting.every((name) => over.includes(name));
}

/** What the rule below reads of a query's result. */
export type Lookup = { data: unknown; isFetched: boolean; isFetching: boolean; fetchStatus: "fetching" | "paused" | "idle"; refetch: () => unknown };

/**
 * Whether every lookup has had its first answer, or its first failure. `isPending` does not say so: a query that failed and
 * has no data is pending again each time it is asked anew (after every save, live event or return to the window). One
 * that is switched off has nothing to wait for.
 */
export const answered = (lookups: Pick<Lookup, "isFetched" | "fetchStatus">[]) => lookups.every((query) => query.isFetched || query.fetchStatus === "idle");

/** The lookups that failed and left nothing to show, also while they are asked again. */
export const unanswered = <Q extends Pick<Lookup, "data" | "isFetched">>(lookups: Q[]) => lookups.filter((query) => query.isFetched && query.data === undefined);

/**
 * True from the first render in which `ready` is, and then for as long as `visit` (the page and what its reader asked it for)
 * stays the same: what has been shown is not taken away again for a loader.
 */
export function useOnce(ready: boolean, visit = ""): boolean {
  const [shown, setShown] = useState<string>();
  if (ready && shown !== visit) setShown(visit);
  return ready || shown === visit;
}

/** Names a page shows without, and how to ask for them again. */
export type Missing = { busy: boolean; retry: () => unknown };

/**
 * The wait for the names a page is drawn with (labels, people, milestones, issue types): it ends once, with the first answer
 * or failure of each, or after LOOKUP_LIMIT_MS when one does not answer at all, and does not come back during the visit (ADR
 * 0188). `known` is whether the page knows yet which lookups it needs. Names that could not be read are `missing`: the page
 * shows without them and offers to try again (`NamesMissing`). Those still on their way are neutral words until they come.
 * `names` says which lookup is which where another visit asks for the same ones: without it each visit counts its own time.
 */
export function useLookups(lookups: Lookup[], known = true, visit = "", names?: string[]): { settled: boolean; missing: Missing | undefined } {
  const waiting = known && !answered(lookups);
  const overdue = useOverdue(waiting ? lookups.flatMap((lookup, at) => answered([lookup]) ? [] : [names?.[at] ?? `${visit} ${String(at)}`]) : []);
  const settled = useOnce(known && (!waiting || overdue), visit);
  const failed = unanswered(lookups);
  return { settled, missing: failed.length === 0 ? undefined
    : { busy: failed.some((query) => query.isFetching), retry: () => Promise.all(failed.map((query) => query.refetch())) } };
}

import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

/** How long a view waits for a read that does not answer, after the last one that did: on a quick connection, and at most. */
const STALLED_MS = 1500;
const STALLED_MAX_MS = 3000;
/** A browser that was busy drawing may have the answers waiting behind the timer: they get this long to be taken in. */
const GRACE_MS = 100;

/** How long the reads of this tab have been taking, the slowest of the last few. */
let pace = 0;
/** A read has answered after `ms`. */
export const readTook = (ms: number) => { pace = Math.max(ms, pace * .8); };
/** How long without an answer counts as a read that hangs: three times what reads take here, so that a slow connection is not taken for one. */
export const stalledAfter = () => Math.min(STALLED_MAX_MS, Math.max(STALLED_MS, 3 * pace));

/** What an issue reads and does not show on its page: the "…" menu's items. */
const unseen = new Set(["watch", "transitions"]);
/** What an issue's page shares with other pages: names, and what its project and workspace offer. */
const shared = new Set(["project", "project-types", "labels", "milestones", "assignable", "people", "assist-providers", "agent-profiles"]);

/** Whether an issue's page is drawn from this query. By what is read, not from a list of the page's reads, so that a new part is waited for too. */
export function drawsIssue(key: QueryKey, id: string): boolean {
  const [, , , what, , part] = key;
  if (what === "issue") return !unseen.has(String(part));
  if (what === "agent-runs") return key.includes(id);
  // The Milestones page reads each milestone's own issues and notes under the same word.
  return shared.has(String(what)) && !(what === "milestones" && key.length > 5);
}

/** What is not a read and a view still cannot be drawn without: the code of a part of it, a font. */
const works = new Set<Promise<unknown>>();
const worked = new Set<() => void>();
/** Has the view that is getting ready wait for `work` too, whether it succeeds or not. Called from a layout effect of a part of it. */
export function waitFor(work: Promise<unknown>) {
  works.add(work);
  const end = () => { works.delete(work); for (const done of [...worked]) done(); };
  work.then(end, end);
}

/**
 * Whether everything a view is drawn from is here, so that it can be painted in one frame (ADR 0188 §6). `view` names it (another
 * name waits anew; undefined: what it shows is not known yet) and `counts` tells its reads by their keys. The view is mounted
 * meanwhile, out of sight, which is what starts its reads. In are: every first read that counts, its failure included; the reads
 * those lead to; `waitFor`; and last what `after` asks for once all of that is drawn. One that hangs is waited for `stalledAfter()`
 * from the last answer. True at once, before the first paint, when all of it is known already, and it stays true for that view.
 */
export function useReads(view: string | undefined, counts: (key: QueryKey) => boolean, after?: () => Promise<unknown> | undefined): boolean {
  const client = useQueryClient();
  const [settled, setSettled] = useState<string>();
  const read = useEffectEvent((query: { queryKey: QueryKey; state: { status: string } }) => query.state.status === "pending" && counts(query.queryKey));
  const landed = useEffectEvent((key: QueryKey) => counts(key));
  const end = useEffectEvent(() => {
    const more = after?.();
    if (more) waitFor(more);
    else setSettled(view);
  });
  const giveUp = useEffectEvent(() => { setSettled(view); });
  useLayoutEffect(() => {
    if (view === undefined) return;
    // The parts' reads exist by now and start after this. One that is switched off has nothing to wait for.
    const first = client.getQueryCache().findAll({ predicate: (query) => read(query) });
    // eslint-disable-next-line react-hooks/set-state-in-effect -- before the paint: from the next one on this frame would be a step of its own
    if (works.size === 0 && !first.some((query) => (query.options as { enabled?: unknown }).enabled !== false || query.state.fetchStatus === "fetching")) end();
  }, [client, view]);
  // Runs after the parts' own effects, which start their reads.
  useEffect(() => {
    if (view === undefined) return;
    // A read nobody on the page uses is one made ahead for another view.
    const waiting = () => works.size > 0 || client.isFetching({ predicate: (query) => query.getObserversCount() > 0 && read(query) }) > 0;
    // What landed is drawn, and the reads it leads to are started, in the next task, so the answer is taken in the one after it.
    let turn: ReturnType<typeof setTimeout>;
    const check = () => {
      clearTimeout(turn);
      turn = setTimeout(() => { turn = setTimeout(() => { if (!waiting()) end(); }); });
    };
    let limit: ReturnType<typeof setTimeout>;
    const wait = () => { clearTimeout(limit); limit = setTimeout(() => { limit = setTimeout(giveUp, GRACE_MS); }, stalledAfter()); };
    const unsubscribe = client.getQueryCache().subscribe((event) => {
      if (event.type === "updated" && (event.action.type === "success" || event.action.type === "error") && landed(event.query.queryKey as QueryKey)) wait();
      check();
    });
    const done = () => { wait(); check(); };
    worked.add(done);
    done();
    return () => { unsubscribe(); worked.delete(done); clearTimeout(turn); clearTimeout(limit); };
  }, [client, view]);
  return view !== undefined && settled === view;
}

/** `useReads` for the page of an issue: none of it is drawn until all its parts can be, its title and description included. */
export const useSettled = (issue: { id: string } | undefined, after?: () => Promise<unknown> | undefined) => useReads(issue?.id, (key) => drawsIssue(key, issue?.id ?? ""), after);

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

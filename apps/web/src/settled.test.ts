import { QueriesObserver, QueryClient } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { answered, unanswered, useOnce, type Lookup } from "./settled.ts";

type Answer = () => Promise<string>;
const later = async () => { await new Promise((done) => { setTimeout(done, 5); }); };
let stop: (() => void) | undefined;
afterEach(() => { stop?.(); stop = undefined; });

/** Lookups as a page has them: what `useQueries` gives it, and each time the rule's answer changes. */
function lookups(...answers: Answer[]) {
  const client = new QueryClient();
  // `_optimisticResults` as `useQueries` sets it: a query about to be asked reads as fetching in the first render already.
  const queries = answers.map((queryFn, at) => ({ queryKey: ["names", at], queryFn, retry: false, _optimisticResults: "optimistic" as const }));
  const observer = new QueriesObserver<Lookup[]>(client, queries);
  const read = () => observer.getOptimisticResult(queries, undefined)[0] as unknown as Lookup[];
  const seen = [answered(read())];
  stop = observer.subscribe(() => { const now = answered(read()); if (now !== seen.at(-1)) seen.push(now); });
  return { client, read, seen };
}
const ok: Answer = async () => { await later(); return "names"; };
const down: Answer = async () => { await later(); throw new Error("no"); };

describe("the wait for names (REV1-2, REV1-3)", () => {
  it("ends with the last first answer", async () => {
    const { read, seen } = lookups(ok, ok);
    await vi.waitFor(() => { expect(answered(read())).toBe(true); });
    expect(seen).toEqual([false, true]);
    expect(unanswered(read())).toEqual([]);
  });

  it("ends with a failure that comes last, and is told of it", async () => {
    const { seen, read } = lookups(ok, async () => { await later(); return down(); });
    await vi.waitFor(() => { expect(seen).toEqual([false, true]); });
    expect(unanswered(read())).toHaveLength(1);
  });

  it("does not come back while a failing lookup is asked again and again", async () => {
    const { client, read, seen } = lookups(ok, down);
    await vi.waitFor(() => { expect(answered(read())).toBe(true); });
    for (let time = 0; time < 3; time++) {
      const asked = client.invalidateQueries();
      // The state that took the page away: a query without data is pending again as soon as it is asked.
      expect(client.getQueryState(["names", 1])?.status).toBe("pending");
      expect(unanswered(read())).toHaveLength(1);
      await asked;
    }
    expect(seen).toEqual([false, true]);
  });

  it("nothing is missing once a failed lookup answers after all", async () => {
    let up = false;
    const { client, read, seen } = lookups(async () => up ? ok() : down());
    await vi.waitFor(() => { expect(unanswered(read())).toHaveLength(1); });
    up = true;
    await client.invalidateQueries();
    expect(unanswered(read())).toEqual([]);
    expect(seen).toEqual([false, true]);
  });

  it("waits for a slow lookup, not for one that is switched off", () => {
    const query = { isFetched: false, fetchStatus: "fetching" as const };
    expect(answered([query])).toBe(false);
    expect(answered([{ ...query, fetchStatus: "paused" }])).toBe(false);
    expect(answered([{ ...query, fetchStatus: "idle" }])).toBe(true);
    expect(answered([])).toBe(true);
  });
});

describe("useOnce", () => {
  // One component drawn several times in one render: a render-phase update runs it again at once, with its state.
  const run = (steps: { ready: boolean; visit: string }[]) => {
    const out: boolean[] = [];
    const Page = () => {
      const step = steps[out.length] ?? { ready: false, visit: "" };
      const shown = useOnce(step.ready, step.visit);
      out.push(shown);
      return null;
    };
    renderToStaticMarkup(createElement(Page));
    return out;
  };
  it("stays true for the same visit when what it waited for is gone again", () => {
    expect(run([{ ready: true, visit: "a" }, { ready: false, visit: "a" }])).toEqual([true, true]);
  });
  it("waits anew for another list", () => {
    expect(run([{ ready: true, visit: "a" }, { ready: false, visit: "b" }])).toEqual([true, false]);
  });
});

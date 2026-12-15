import { InfiniteQueryObserver, QueryClient, QueryObserver } from "@tanstack/react-query";
import { expect, test, vi } from "vitest";
import { coalescer, invalidateScope } from "./realtime.tsx";

test("an event during Load more keeps the requested page and refetches after it", async () => {
  const client = new QueryClient();
  const calls: number[] = [];
  let release = () => {};
  const observer = new InfiniteQueryObserver(client, {
    queryKey: ["schoty", "u", "o", "admin", "audit"],
    initialPageParam: 0,
    getNextPageParam: (last: number) => (last < 5 ? last + 1 : undefined),
    queryFn: async ({ pageParam }: { pageParam: number }) => {
      calls.push(pageParam);
      if (pageParam === 1 && calls.filter((p) => p === 1).length === 1) await new Promise<void>((resolve) => { release = resolve; });
      return pageParam;
    },
  });
  const unsubscribe = observer.subscribe(() => {});
  await observer.refetch();
  const more = observer.fetchNextPage();
  await Promise.resolve();
  invalidateScope(client, ["schoty", "u", "o"]);
  release();
  expect((await more).data?.pages).toEqual([0, 1]);
  await expect.poll(() => calls.length).toBe(4);
  expect(calls).toEqual([0, 1, 0, 1]);
  expect(observer.getCurrentResult().data?.pages).toEqual([0, 1]);
  unsubscribe();
  client.clear();
});

test("a burst of events during a fetch neither cancels it nor queues more than one refetch (A08-2)", async () => {
  const client = new QueryClient();
  let calls = 0;
  let aborted = 0;
  let release = () => {};
  const observer = new QueryObserver(client, {
    queryKey: ["schoty", "u", "o", "issues", "p"],
    queryFn: async ({ signal }) => {
      calls++;
      signal.addEventListener("abort", () => { aborted++; });
      if (calls === 2) await new Promise<void>((resolve) => { release = resolve; });
      return calls;
    },
  });
  const unsubscribe = observer.subscribe(() => {});
  await expect.poll(() => observer.getCurrentResult().data).toBe(1);
  invalidateScope(client, ["schoty", "u", "o"], new Set(["issues"]));
  await expect.poll(() => calls).toBe(2);
  for (let i = 0; i < 200; i++) invalidateScope(client, ["schoty", "u", "o"], new Set(["issues"]));
  release();
  await expect.poll(() => observer.getCurrentResult().data).toBe(3);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(calls).toBe(3);
  expect(aborted).toBe(0);
  unsubscribe();
  client.clear();
});

test("events are coalesced: a few at once, the rest of a burst together at most once a second, with a trailing run (A08-2)", () => {
  vi.useFakeTimers();
  try {
    const runs: (string[] | undefined)[] = [];
    const events = coalescer((segments) => { runs.push(segments && [...segments].sort()); }, 1_000, 3);
    events.add(new Set(["issues"]));
    vi.advanceTimersByTime(0);
    expect(runs).toEqual([["issues"]]);
    for (let i = 0; i < 1_000; i++) { events.add(new Set(["issues"])); events.add(new Set(["notifications"])); vi.advanceTimersByTime(0.5); }
    // 1,000 events each of two kinds over half a second: the two refetches left run at once, the rest wait.
    expect(runs).toHaveLength(3);
    vi.advanceTimersByTime(1_000);
    // One trailing run with both kinds.
    expect(runs).toEqual([["issues"], ["issues", "notifications"], ["issues", "notifications"], ["issues", "notifications"]]);
    events.add(undefined);
    events.add(new Set(["board"]));
    vi.advanceTimersByTime(1_000);
    expect(runs.at(-1)).toBeUndefined();
    expect(runs).toHaveLength(5);
    events.add(new Set(["issues"]));
    events.cancel();
    vi.advanceTimersByTime(5_000);
    expect(runs).toHaveLength(5);
  } finally {
    vi.useRealTimers();
  }
});

test("another person's edits a few in a row refetch at once; a long stream at most once a second (A14-Q1)", () => {
  vi.useFakeTimers();
  try {
    let runs = 0;
    const events = coalescer(() => { runs++; }, 1_000, 3);
    // Three renames 300 ms apart (A14-Q1 waited up to 1.35 s for the second and third).
    for (let i = 1; i <= 3; i++) {
      events.add(new Set(["board"]));
      vi.advanceTimersByTime(0);
      expect(runs).toBe(i);
      vi.advanceTimersByTime(300);
    }
    // After a quiet spell, an isolated event refetches at once again.
    vi.advanceTimersByTime(5_000);
    events.add(new Set(["board"]));
    vi.advanceTimersByTime(0);
    expect(runs).toBe(4);
    // An event every 10 ms for 10 s: the burst allowance, then one run a second.
    vi.advanceTimersByTime(5_000);
    runs = 0;
    for (let i = 0; i < 1_000; i++) { events.add(new Set(["issues"])); vi.advanceTimersByTime(10); }
    vi.advanceTimersByTime(1_000);
    expect(runs).toBeGreaterThanOrEqual(10);
    expect(runs).toBeLessThanOrEqual(14);
  } finally {
    vi.useRealTimers();
  }
});

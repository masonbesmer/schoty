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

test("events are coalesced: the first at once, the rest together at most once a second, with a trailing run (A08-2)", () => {
  vi.useFakeTimers();
  try {
    const runs: (string[] | undefined)[] = [];
    const events = coalescer((segments) => { runs.push(segments && [...segments].sort()); }, 1_000);
    events.add(new Set(["issues"]));
    vi.advanceTimersByTime(0);
    expect(runs).toEqual([["issues"]]);
    for (let i = 0; i < 1_000; i++) { events.add(new Set(["issues"])); events.add(new Set(["notifications"])); vi.advanceTimersByTime(0.5); }
    vi.advanceTimersByTime(1_000);
    // 1,000 events each of two kinds over half a second: one trailing run with both kinds.
    expect(runs).toEqual([["issues"], ["issues", "notifications"]]);
    events.add(undefined);
    events.add(new Set(["board"]));
    vi.advanceTimersByTime(1_000);
    expect(runs.at(-1)).toBeUndefined();
    expect(runs).toHaveLength(3);
    events.add(new Set(["issues"]));
    events.cancel();
    vi.advanceTimersByTime(5_000);
    expect(runs).toHaveLength(3);
  } finally {
    vi.useRealTimers();
  }
});

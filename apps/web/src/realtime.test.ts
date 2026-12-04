import { InfiniteQueryObserver, QueryClient } from "@tanstack/react-query";
import { expect, test } from "vitest";
import { invalidateScope } from "./realtime.tsx";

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

// @vitest-environment jsdom
import { notifyManager, QueryClient, QueryObserver } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { keepFailures, keepLeaving, retryInPlace } from "./retry.ts";
import { seen, unseenYet } from "./route.ts";

/** A query that failed, and what its page draws from then on. Told as `useQuery` tells React: batched, and it reads the result then. */
async function failed(client: QueryClient, key: string, answer: () => Promise<string>) {
  const observer = new QueryObserver(client, { queryKey: [key], queryFn: answer, retry: false });
  const states: string[] = [];
  observer.subscribe(notifyManager.batchCalls(() => {
    const result = observer.getCurrentResult();
    states.push(`${result.status}${result.isFetching ? " asking" : ""}`);
  }));
  await vi.waitFor(() => { expect(observer.getCurrentResult().status).toBe("error"); });
  states.length = 0;
  return { observer, states };
}

it("keeps the failure while it asks again, and replaces it by the data", async () => {
  const client = new QueryClient();
  let fails = true;
  // The answer takes a moment, as one from a server does: an instant one would leave no time in which the page asks.
  const { observer, states } = await failed(client, "a", async () => {
    await new Promise((done) => { setTimeout(done, 20); });
    if (fails) throw new Error("no");
    return "here";
  });
  retryInPlace(client, () => observer.refetch());
  expect(observer.getCurrentResult()).toMatchObject({ status: "error", isFetching: true });
  await vi.waitFor(() => { expect(observer.getCurrentResult()).toMatchObject({ status: "error", isFetching: false }); });
  fails = false;
  retryInPlace(client, () => observer.refetch());
  await vi.waitFor(() => { expect(observer.getCurrentResult()).toMatchObject({ status: "success", data: "here", error: null }); });
  expect(states).toContain("error asking");
  expect(states).not.toContain("pending asking");
});

it("leaves a failed query alone that is not asked again", async () => {
  const client = new QueryClient();
  const { observer } = await failed(client, "b", () => Promise.reject(new Error("no")));
  const other = await failed(client, "c", () => Promise.resolve().then(() => { throw new Error("no"); }));
  retryInPlace(client, () => observer.refetch());
  expect(other.observer.getCurrentResult()).toMatchObject({ status: "error", isFetching: false });
  expect(other.states).toEqual([]);
});

it("just asks without a query client", () => {
  const ask = vi.fn();
  retryInPlace(undefined, ask);
  expect(ask).toHaveBeenCalledOnce();
});

it("keeps the failure also when the read is asked again by itself, until a page is opened anew (Y1-C2)", async () => {
  const client = new QueryClient();
  keepFailures(client);
  const { observer, states } = await failed(client, "d", async () => { await new Promise((done) => { setTimeout(done, 5); }); throw new Error("no"); });
  void client.invalidateQueries();
  expect(observer.getCurrentResult()).toMatchObject({ status: "error", isFetching: true });
  await vi.waitFor(() => { expect(observer.getCurrentResult()).toMatchObject({ status: "error", isFetching: false }); });
  expect(states).not.toContain("pending asking");
  observer.destroy();
  const next = new QueryObserver(client, { queryKey: ["d"], queryFn: () => Promise.resolve("here"), retry: false });
  next.subscribe(() => undefined);
  expect(next.getCurrentResult().status).toBe("pending");
  await vi.waitFor(() => { expect(next.getCurrentResult()).toMatchObject({ status: "success", data: "here" }); });
});

it("does not say in a page that is being left that what it shows is gone, and asks again once it is left or stays (Y3-C3)", async () => {
  const client = new QueryClient();
  keepLeaving(client);
  let gone = false;
  const observer = new QueryObserver(client, { queryKey: ["view"], queryFn: () => gone ? Promise.reject(new Error("deleted")) : Promise.resolve("a view"), retry: false });
  const states: string[] = [];
  observer.subscribe(notifyManager.batchCalls(() => { states.push(observer.getCurrentResult().status); }));
  await vi.waitFor(() => { expect(observer.getCurrentResult().data).toBe("a view"); });
  gone = true;
  states.length = 0;
  const by = {};
  unseenYet(by);
  await client.invalidateQueries();
  await new Promise((done) => { setTimeout(done, 5); });
  expect(observer.getCurrentResult()).toMatchObject({ status: "success", data: "a view", error: null });
  expect(states).not.toContain("error");
  seen(by);
  await vi.waitFor(() => { expect(observer.getCurrentResult().status).toBe("error"); });
});

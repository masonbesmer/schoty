import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { retryInPlace } from "./retry.ts";

/** A query that failed, and what its page draws from then on: React reads the current result when it is told of a change. */
async function failed(client: QueryClient, key: string, answer: () => Promise<string>) {
  const observer = new QueryObserver(client, { queryKey: [key], queryFn: answer, retry: false });
  const states: string[] = [];
  observer.subscribe(() => {
    const result = observer.getCurrentResult();
    states.push(`${result.status}${result.isFetching ? " asking" : ""}`);
  });
  await vi.waitFor(() => { expect(observer.getCurrentResult().status).toBe("error"); });
  states.length = 0;
  return { observer, states };
}

it("keeps the failure while it asks again, and replaces it by the data", async () => {
  const client = new QueryClient();
  let fails = true;
  const { observer, states } = await failed(client, "a", () => fails ? Promise.reject(new Error("no")) : Promise.resolve("here"));
  retryInPlace(client, () => observer.refetch());
  expect(observer.getCurrentResult()).toMatchObject({ status: "error", isFetching: true });
  await vi.waitFor(() => { expect(observer.getCurrentResult()).toMatchObject({ status: "error", isFetching: false }); });
  fails = false;
  retryInPlace(client, () => observer.refetch());
  await vi.waitFor(() => { expect(observer.getCurrentResult()).toMatchObject({ status: "success", data: "here", error: null }); });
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

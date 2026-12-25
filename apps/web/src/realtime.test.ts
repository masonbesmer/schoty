import { InfiniteQueryObserver, QueryClient, QueryObserver } from "@tanstack/react-query";
import { expect, test, vi } from "vitest";
import { APIError } from "./api.ts";
import { accessRecheck, coalescer, eventSegments, invalidateScope } from "./realtime.tsx";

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

/** A WebSocket stand-in: the test plays the server's messages. */
class FakeSocket {
  static last: FakeSocket | undefined;
  static readonly OPEN = 1;
  readyState = 1;
  sent: unknown[] = [];
  onmessage: ((event: { data: string }) => void) | undefined;
  onclose: ((event: { code: number }) => void) | undefined;
  constructor() { FakeSocket.last = this; }
  send(data: string) { this.sent.push(JSON.parse(data)); }
  close() { this.onclose?.({ code: 1000 }); }
  receive(message: object) { this.onmessage?.({ data: JSON.stringify(message) }); }
}

async function gatedPage(subscribeAfterMs: number | undefined) {
  vi.useFakeTimers();
  vi.stubGlobal("location", new URL("http://localhost/"));
  vi.stubGlobal("WebSocket", FakeSocket);
  const { Stream, trackFetchStarts, SUBSCRIBE_WAIT_MS } = await import("./realtime.tsx");
  const client = new QueryClient();
  trackFetchStarts(client);
  const stream = new Stream(client, "u", "w");
  stream.start();
  const sent: string[] = [];
  // A page's query: its request goes through the stream's gate, as api's middleware sends it.
  const observer = new QueryObserver(client, {
    queryKey: ["schoty", "u", "w", "projects"],
    queryFn: async () => {
      const request = new Request("http://localhost/api/v4/workspaces/w/projects");
      await stream.gateReads.onRequest({ request });
      sent.push(request.url);
      return sent.length;
    },
  });
  const unsubscribe = observer.subscribe(() => {});
  // Another workspace's reads and this workspace's writes never wait.
  const passed: string[] = [];
  void stream.gateReads.onRequest({ request: new Request("http://localhost/api/v4/workspaces/x/projects") }).then(() => { passed.push("other"); });
  void stream.gateReads.onRequest({ request: new Request("http://localhost/api/v4/workspaces/w/issues", { method: "POST" }) }).then(() => { passed.push("write"); });
  await vi.advanceTimersByTimeAsync(10);
  expect(passed.sort()).toEqual(["other", "write"]);
  expect(sent).toEqual([]);
  if (subscribeAfterMs !== undefined) await vi.advanceTimersByTimeAsync(subscribeAfterMs);
  else await vi.advanceTimersByTimeAsync(SUBSCRIBE_WAIT_MS);
  const socket = FakeSocket.last;
  socket?.receive({ type: "hello" });
  socket?.receive({ type: "subscribed", workspace: "w", reason: "subscribed", cursor: "c1" });
  await vi.advanceTimersByTimeAsync(50);
  const result = { sent: sent.length, data: observer.getCurrentResult().data };
  unsubscribe();
  stream.close();
  client.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  return result;
}

test("a page's first reads wait for the stream to subscribe and then run once (ADR 0164)", async () => {
  expect(await gatedPage(20)).toEqual({ sent: 1, data: 1 });
});

test("reads that could not wait for the subscription are fetched again once it starts (ADR 0164)", async () => {
  expect(await gatedPage(undefined)).toEqual({ sent: 2, data: 2 });
});

/** A stream over FakeSocket with fake timers; `run` drives it. */
async function withStream(run: (stream: import("./realtime.tsx").Stream, socket: () => FakeSocket, client: QueryClient) => Promise<void>) {
  vi.useFakeTimers();
  vi.stubGlobal("location", new URL("http://localhost/"));
  vi.stubGlobal("WebSocket", FakeSocket);
  const { api } = await import("./api.ts");
  const asked = vi.spyOn(api, "GET").mockRejectedValue(new Error("offline"));
  const { Stream } = await import("./realtime.tsx");
  const client = new QueryClient();
  const stream = new Stream(client, "u", "w");
  stream.start();
  try {
    await run(stream, () => { if (!FakeSocket.last) throw new Error("no socket"); return FakeSocket.last; }, client);
    return asked.mock.calls.map((call: unknown[]) => call[0]);
  } finally {
    stream.close();
    client.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    asked.mockRestore();
  }
}
const greet = (socket: FakeSocket) => {
  socket.receive({ type: "hello", heartbeatMs: 20_000, presenceTtlMs: 60_000 });
  socket.receive({ type: "subscribed", workspace: "w", reason: "subscribed", cursor: "c1" });
};

test("a stream that falls silent for 2.5 heartbeats reads as offline and reconnects from its cursor (P26-010)", async () => {
  await withStream(async (stream, socket) => {
    const first = socket();
    greet(first);
    await vi.advanceTimersByTimeAsync(40_000);
    first.receive({ type: "heartbeat" });
    await vi.advanceTimersByTimeAsync(49_000);
    expect(stream.status).toBe("live");
    // The dead connection gives no close event until much later.
    first.close = () => undefined;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(stream.status).toBe("offline");
    await vi.advanceTimersByTimeAsync(30_000);
    const second = socket();
    expect(second).not.toBe(first);
    // A late message of the old connection changes nothing.
    first.receive({ type: "presence", issueId: "i", viewers: [{ userId: "x", displayName: "X" }] });
    expect(stream.viewers("i")).toBeUndefined();
    second.receive({ type: "hello", heartbeatMs: 20_000 });
    expect(second.sent).toEqual([{ type: "subscribe", workspace: "w", cursor: "c1" }]);
  });
});

test("a cursor the server no longer knows counts as changed access, and the page is read again once (ADR 0023)", async () => {
  await withStream(async (_stream, socket, client) => {
    greet(socket());
    let asked = 0;
    let refused = false;
    const observer = new QueryObserver(client, { queryKey: ["schoty", "u", "w", "issue"], retry: false, queryFn: () => {
      asked++;
      return refused ? Promise.reject(new APIError(new Response(null, { status: 404 }))) : Promise.resolve("text");
    } });
    const unsubscribe = observer.subscribe(() => undefined);
    await vi.advanceTimersByTimeAsync(10);
    socket().onclose?.({ code: 1006 });
    refused = true;
    await vi.advanceTimersByTimeAsync(1_000);
    socket().receive({ type: "hello" });
    socket().receive({ type: "resync_required", workspace: "w", reason: "cursor_invalid", cursor: "c2" });
    socket().receive({ type: "subscribed", workspace: "w", reason: "subscribed", cursor: "c2" });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(observer.getCurrentResult()).toMatchObject({ data: undefined, status: "error" });
    expect(asked).toBe(2);
    unsubscribe();
  });
});

test("viewers are forgotten while disconnected and when the server ends this person's presence (P14-017, P26-014)", async () => {
  await withStream(async (stream, socket) => {
    greet(socket());
    stream.watch("i");
    const ava = [{ userId: "a", displayName: "Ava" }];
    socket().receive({ type: "presence", issueId: "i", viewers: ava });
    expect(stream.viewers("i")).toEqual(ava);
    socket().receive({ type: "error", code: "presence_denied", issueId: "i" });
    expect(stream.viewers("i")).toBeUndefined();
    socket().receive({ type: "presence", issueId: "i", viewers: ava });
    socket().onclose?.({ code: 1006 });
    expect(stream.status).toBe("offline");
    expect(stream.viewers("i")).toBeUndefined();
    await Promise.resolve();
  });
});

test("a refused connection asks who is signed in, so an ended session is noticed; a dropped one does not (P01-019)", async () => {
  expect(await withStream((_stream, socket) => { socket().onclose?.({ code: 1006 }); return Promise.resolve(); })).toEqual(["/me"]);
  expect(await withStream((_stream, socket) => { greet(socket()); socket().onclose?.({ code: 1006 }); return Promise.resolve(); })).toEqual([]);
});

test("an event refetches what it can have changed, and everything only when that is unknown (P26-011)", () => {
  expect(eventSegments("comment.created", "comment")).toEqual(new Set(["issue"]));
  expect(eventSegments("attachment.deleted", "attachment")).toEqual(new Set(["issue"]));
  expect(eventSegments("dashboard.updated", "dashboard")).toEqual(new Set(["dashboard"]));
  expect(eventSegments("project.milestones_changed", "project")?.has("milestones")).toBe(true);
  expect(eventSegments("issue.updated", "issue")?.has("schedule")).toBe(true);
  for (const [type, resource] of [["project.updated", "project"], ["workflow.published", "workflow"], ["workspace.updated", "workspace"], ["thing.changed", "thing"]]) {
    expect(eventSegments(type, resource)).toBeUndefined();
  }
});

/** Queries of a page whose answers the test sets: a value, a status that refuses, or "offline". */
async function accessPage(run: (page: {
  client: QueryClient; answers: Record<string, unknown>; asked: Record<string, number>; seen: Record<string, unknown[]>;
  read: (name: string) => { data: unknown; status: string }; show: (name: string) => () => void; access: ReturnType<typeof accessRecheck>;
}) => Promise<void>) {
  vi.useFakeTimers();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const answers: Record<string, unknown> = {};
  const asked: Record<string, number> = {};
  const seen: Record<string, unknown[]> = {};
  const observers: Record<string, QueryObserver> = {};
  const show = (name: string) => {
    const observer = observers[name] = new QueryObserver(client, { queryKey: ["schoty", "u", "w", name] as readonly unknown[], queryFn: async () => {
      asked[name] = (asked[name] ?? 0) + 1;
      const answer = answers[name];
      await new Promise((resolve) => setTimeout(resolve, 10));
      if (answer === "offline") throw new TypeError("Failed to fetch");
      if (typeof answer === "number") throw new APIError(new Response(null, { status: answer }));
      return answer;
    } });
    return observer.subscribe((result) => { (seen[name] ??= []).push(result.data); });
  };
  const access = accessRecheck(client, ["schoty", "u", "w"]);
  try {
    await run({ client, answers, asked, seen, show, access, read: (name) => { const { data, status } = observers[name]?.getCurrentResult() ?? {}; return { data, status: status ?? "" }; } });
  } finally {
    access.stop();
    client.clear();
    vi.useRealTimers();
  }
}

test("changed access reads the page again without blanking it, and drops only what is refused (ADR 0023)", async () => {
  await accessPage(async ({ client, answers, asked, seen, show, read, access }) => {
    Object.assign(answers, { projects: "A, B", issue: "text of B", comments: "comments of B", closed: "of B" });
    const close = show("closed");
    for (const name of ["projects", "issue", "comments"]) show(name);
    await vi.advanceTimersByTimeAsync(20);
    close();
    Object.assign(seen, { projects: [], issue: [] });
    Object.assign(answers, { projects: "A", issue: 404, comments: 403 });
    access.changed();
    // Nothing on the page goes before its answer is in; what no page shows goes at once.
    expect([read("projects").data, read("issue").data]).toEqual(["A, B", "text of B"]);
    expect(client.getQueryData(["schoty", "u", "w", "closed"])).toBeUndefined();
    await vi.advanceTimersByTimeAsync(20);
    expect(seen.projects).not.toContain(undefined);
    expect(read("projects")).toEqual({ data: "A", status: "success" });
    expect(read("issue")).toEqual({ data: undefined, status: "error" });
    expect(read("comments")).toEqual({ data: undefined, status: "error" });
    // Every answer is in: nothing is asked again. Access given back shows the issue again.
    await vi.advanceTimersByTimeAsync(120_000);
    expect(asked).toMatchObject({ projects: 2, issue: 2 });
    answers.issue = "text of B";
    access.changed();
    await vi.advanceTimersByTimeAsync(20);
    expect(read("issue")).toEqual({ data: "text of B", status: "success" });
  });
});

test("a recheck that fails without an answer keeps the page and asks again until the server says", async () => {
  await accessPage(async ({ client, answers, asked, show, read, access }) => {
    Object.assign(answers, { issue: "text", other: "text" });
    show("issue");
    show("other");
    await vi.advanceTimersByTimeAsync(20);
    Object.assign(answers, { issue: "offline", other: 503 });
    access.changed();
    await vi.advanceTimersByTimeAsync(20);
    expect([read("issue").data, read("other").data]).toEqual(["text", "text"]);
    // What the app itself writes into the cache is no answer.
    client.setQueryData(["schoty", "u", "w", "issue"], "text, edited");
    Object.assign(answers, { issue: 404, other: "new text" });
    await vi.advanceTimersByTimeAsync(2_100);
    expect(read("issue").data).toBeUndefined();
    expect(read("other").data).toBe("new text");
    const before = { ...asked };
    await vi.advanceTimersByTimeAsync(120_000);
    expect(asked).toEqual(before);
  });
});

test("access that changes again while it is rechecked, and reads begun before it, end at the latest answer", async () => {
  await accessPage(async ({ answers, show, read, access, seen }) => {
    answers.list = "with B";
    show("list");
    await vi.advanceTimersByTimeAsync(20);
    seen.list = [];
    // A page opened just before the change: its first answer is from before it and never shows.
    answers.late = "text of B";
    show("late");
    await vi.advanceTimersByTimeAsync(5);
    Object.assign(answers, { list: 404, late: 404 });
    access.changed();
    await vi.advanceTimersByTimeAsync(5);
    answers.list = "with B, again";
    access.changed();
    // And one opened meanwhile.
    answers.next = "new page";
    show("next");
    await vi.advanceTimersByTimeAsync(30);
    expect(seen.late).not.toContain("text of B");
    expect(read("late")).toEqual({ data: undefined, status: "error" });
    expect(seen.list).not.toContain(undefined);
    expect(read("list").data).toBe("with B, again");
    expect(read("next").data).toBe("new page");
  });
});

test("the issue that gets ready is the one viewed, and the open one again when it is called off", async () => {
  await withStream((stream, socket) => {
    greet(socket());
    const viewed = () => socket().sent.filter((item) => (item as { type: string }).type === "presence").map((item) => (item as { issueId: string | null }).issueId);
    const from = viewed().length;
    const first = stream.view("a");
    const second = stream.view("b");
    second();
    const third = stream.view("c");
    // The page it was opened from goes: nothing new to say.
    first();
    third();
    expect(viewed().slice(from)).toEqual(["a", "b", "a", "c", null]);
    return Promise.resolve();
  });
});

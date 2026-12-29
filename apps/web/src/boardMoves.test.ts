import { InfiniteQueryObserver, QueryClient, type InfiniteData } from "@tanstack/react-query";
import { afterEach, describe, expect, it } from "vitest";
import { drawAnswer, limitNote, withCard, withHeld, withoutCard } from "./boardMoves.ts";

describe("limitNote (ADR 0209)", () => {
  it("says nothing without a limit or under it", () => {
    expect(limitNote("Doing", undefined, 4)).toBe("");
    expect(limitNote("Doing", 3, undefined)).toBe("");
    expect(limitNote("Doing", 3, 2)).toBe("");
  });
  it("says when the column reached its limit and when it is over it", () => {
    expect(limitNote("Doing", 3, 3)).toBe("Doing is now at its limit of 3.");
    expect(limitNote("Doing", 3, 5)).toBe("Doing is over its limit of 3.");
  });
});

const card = (id: string) => ({ id });
const column = (...pages: string[][]) => ({ pages: pages.map((items) => ({ items: items.map(card), total: pages.flat().length })), pageParams: pages.map(() => undefined) });
const ids = (data: { pages: { items: { id: string }[] }[] }) => data.pages.map((page) => page.items.map((item) => item.id).join(""));
const totals = (data: { pages: { total: number }[] }) => data.pages.map((page) => page.total);

describe("withoutCard", () => {
  it("takes the card out of its page and counts one less on every page", () => {
    const next = withoutCard(column(["a", "b"], ["c"]), "b");
    expect(ids(next)).toEqual(["a", "c"]);
    expect(totals(next)).toEqual([2, 2]);
  });
  it("leaves a column that does not hold the card as it is", () => {
    const old = column(["a"]);
    expect(withoutCard(old, "x")).toBe(old);
  });
});

describe("withCard", () => {
  it("puts the card after the named previous card", () => {
    const next = withCard(column(["a", "b"], ["c"]), card("x"), { previousId: "a", nextId: "b" });
    expect(ids(next)).toEqual(["axb", "c"]);
    expect(totals(next)).toEqual([4, 4]);
  });
  it("puts it after a previous card that ends a page, not at the start of every page", () => {
    expect(ids(withCard(column(["a", "b"], ["c"]), card("x"), { previousId: "b" }))).toEqual(["abx", "c"]);
  });
  it("puts it before the next card when the previous one is not named or not loaded", () => {
    expect(ids(withCard(column(["a", "b"]), card("x"), { nextId: "a" }))).toEqual(["xab"]);
    expect(ids(withCard(column(["a"], ["b", "c"]), card("x"), { previousId: "gone", nextId: "c" }))).toEqual(["a", "bxc"]);
  });
  it("puts it at the end of what is loaded without a neighbour, also in an empty column", () => {
    expect(ids(withCard(column(["a"], ["b"]), card("x")))).toEqual(["a", "bx"]);
    const empty = withCard(column([]), card("x"));
    expect(ids(empty)).toEqual(["x"]);
    expect(totals(empty)).toEqual([1]);
  });
  it("moves a card the column already holds (a reorder) and keeps the count", () => {
    const next = withCard(column(["a", "b", "c"]), card("a"), { previousId: "c" });
    expect(ids(next)).toEqual(["bca"]);
    expect(totals(next)).toEqual([3]);
  });
  it("replaces the old copy with the answered one", () => {
    const renamed: { id: string } = { id: "a" };
    const next = withCard(column(["a", "b"]), renamed, { nextId: "b" });
    expect(next.pages[0]?.items[0]).toBe(renamed);
  });
});

describe("withHeld", () => {
  const held = { card: card("x"), column: "todo", place: { previousId: "a", nextId: "b" } };
  it("keeps the card where it waits when its column was read after the move", () => {
    const next = withHeld(column(["a", "b"]), "todo", held);
    expect(ids(next)).toEqual(["axb"]);
    expect(totals(next)).toEqual([3]);
  });
  it("hides it in every other column until the answer", () => {
    const next = withHeld(column(["c", "x"]), "doing", held);
    expect(ids(next)).toEqual(["c"]);
    expect(totals(next)).toEqual([1]);
  });
  it("leaves the column alone while the card is already in its place", () => {
    const old = column(["a", "x", "b"]);
    expect(withHeld(old, "todo", held)).toBe(old);
  });
  it("shows a card reordered within its column in its new place at once", () => {
    const next = withHeld(column(["x", "a", "b"]), "todo", held);
    expect(ids(next)).toEqual(["axb"]);
    expect(totals(next)).toEqual([3]);
  });
});

describe("drawAnswer", () => {
  type Item = { id: string; version: number };
  type Lane = { items: Item[]; total: number };
  const board = ["schoty", "u", "w", "board", "v"];
  const names = ["todo", "doing", "done"];
  /** A server with its board, and a client that shows it. While `held`, what the server read is answered only on `land()`. */
  function setup(todo: string[] = []) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const server = Object.fromEntries(names.map((name) => [name, (name === "todo" ? todo : []).map((id): Item => ({ id, version: 1 }))]));
    let held = false;
    let waiting: (() => void)[] = [];
    const stops = names.map((name) => new InfiniteQueryObserver(client, {
      queryKey: [...board, "cards", name], initialPageParam: 0, getNextPageParam: () => undefined,
      queryFn: async ({ signal }): Promise<Lane> => {
        const items = [...server[name] ?? []];
        if (held) await new Promise<void>((resolve) => { waiting.push(resolve); });
        signal.throwIfAborted();
        return { items, total: items.length };
      },
    }).subscribe(() => undefined));
    const frames: string[] = [];
    const shown = () => names.map((name) => client.getQueryData<InfiniteData<Lane>>([...board, "cards", name])?.pages.flatMap((page) => page.items).map((item) => `${item.id}${String(item.version)}`).join(" ") ?? "").join(" | ");
    const unsubscribe = client.getQueryCache().subscribe(() => { const now = shown(); if (frames.at(-1) !== now) frames.push(now); });
    return {
      client, frames, shown,
      loaded: () => expect.poll(() => client.isFetching()).toBe(0),
      hold: () => { held = true; },
      /** Answers the reads under way, the last one asked first. */
      land: async () => { held = false; const now = waiting.reverse(); waiting = []; for (const go of now) { go(); await new Promise((resolve) => setTimeout(resolve)); } },
      /** The server moves a card (for anyone) and gives its answer. */
      move: (id: string, to: string): Item => {
        const old = Object.values(server).flat().find((item) => item.id === id);
        const next = { id, version: (old?.version ?? 0) + 1 };
        for (const name of names) server[name] = (server[name] ?? []).filter((item) => item.id !== id);
        server[to]?.push(next);
        return next;
      },
      draw: (answer: Item, to: string) => { drawAnswer(client, board, answer, to, {}); },
      reread: () => { void client.invalidateQueries({ queryKey: board }); },
      stop: () => { unsubscribe(); for (const stop of stops) stop(); client.clear(); },
    };
  }
  let the: ReturnType<typeof setup>;
  afterEach(() => { the.stop(); });

  it("draws the answer in both columns before the board is read again", async () => {
    the = setup(["a", "b"]);
    await the.loaded();
    the.draw(the.move("a", "doing"), "doing");
    expect(the.shown()).toBe("b1 | a2 | ");
  });

  it("drops a read that began before the second move and would land after it", async () => {
    the = setup(["a", "b"]);
    await the.loaded();
    the.draw(the.move("a", "doing"), "doing");
    the.hold();
    the.reread();
    const second = the.move("a", "done");
    the.frames.length = 0;
    the.draw(second, "done");
    // Also without a new read of the board, the old one brings nothing.
    await the.land();
    await the.loaded();
    expect(the.shown()).toBe("b1 |  | a3");
    the.reread();
    await the.loaded();
    expect(the.shown()).toBe("b1 |  | a3");
    // One column is set after the other, before anything is drawn: once the card is in its new column it never leaves it.
    expect(the.frames.slice(the.frames.indexOf("b1 |  | a3"))).toEqual(["b1 |  | a3"]);
  });

  it("drops the first read of a column too, which has nothing to show yet", async () => {
    the = setup(["a"]);
    the.hold();
    await Promise.resolve();
    the.draw(the.move("a", "doing"), "doing");
    the.reread();
    await the.land();
    await the.loaded();
    expect(the.shown()).toBe(" | a2 | ");
  });

  it("keeps the first answer on the board, with its version, while the board is read again", async () => {
    the = setup(["a", "b"]);
    await the.loaded();
    the.draw(the.move("a", "doing"), "doing");
    the.hold();
    the.reread();
    expect(the.shown()).toBe("b1 | a2 | ");
    await the.land();
    await the.loaded();
    expect(the.shown()).toBe("b1 | a2 | ");
  });

  it("leaves the first move in place when the second is refused", async () => {
    the = setup(["a", "b"]);
    await the.loaded();
    the.draw(the.move("a", "doing"), "doing");
    // Refused: no answer is drawn, and the board is only read again.
    the.reread();
    await the.loaded();
    expect(the.shown()).toBe("b1 | a2 | ");
  });

  it("keeps another person's move that was read in between, and one whose read it dropped", async () => {
    the = setup(["a", "b", "c"]);
    await the.loaded();
    the.move("b", "done");
    the.reread();
    await the.loaded();
    the.draw(the.move("a", "doing"), "doing");
    expect(the.shown()).toBe("c1 | a2 | b2");
    the.hold();
    the.move("c", "doing");
    the.reread();
    the.draw(the.move("a", "done"), "done");
    expect(the.shown()).toBe("c1 |  | b2 a3");
    the.reread();
    await the.land();
    await the.loaded();
    expect(the.shown()).toBe(" | c2 | b2 a3");
  });

  it("does not draw an answer over a newer copy of the card", async () => {
    the = setup(["a", "b"]);
    await the.loaded();
    const answer = the.move("a", "doing");
    the.move("a", "done");
    the.reread();
    await the.loaded();
    the.draw(answer, "doing");
    expect(the.shown()).toBe("b1 |  | a3");
  });

  it("changes the card of a filtered board in its place, unless a newer copy is there", () => {
    the = setup();
    const key = [...board, "filtered", 1];
    the.client.setQueryData<InfiniteData<Lane>>(key, { pages: [{ items: [{ id: "a", version: 1 }, { id: "b", version: 1 }], total: 2 }], pageParams: [0] });
    const versions = () => the.client.getQueryData<InfiniteData<Lane>>(key)?.pages[0]?.items.map((item) => item.version);
    the.draw({ id: "a", version: 3 }, "doing");
    expect(versions()).toEqual([3, 1]);
    the.draw({ id: "a", version: 2 }, "doing");
    expect(versions()).toEqual([3, 1]);
  });
});

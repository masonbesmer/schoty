// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { act, useLayoutEffect, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { knownIssue } from "./issueReads.ts";
import { PartsDrawn, useLate } from "./late.tsx";
import { HOLD_MAX_MS, HOLD_MS, Stays, useKept, useStill } from "./keep.tsx";
import { useHeldRoute } from "./opening.ts";
import { PageLayer } from "./PageLayer.tsx";
import { isAhead, navigate, PageRoute, pageOf, whenHere, type Route } from "./route.ts";
import { drawsIssue, readTook, stalledAfter, STANDS_MS, useReads, useSettled, useStands, waitFor } from "./settled.ts";

const place = { user: "u", workspace: "w" };
const key = (...parts: unknown[]) => ["schoty", "u", "w", ...parts];

let root: Root;
let box: HTMLElement;
let client: QueryClient;
const draw = (node: ReactNode) => { act(() => { root.render(<QueryClientProvider client={client}>{node}</QueryClientProvider>); }); };
/** Lets promises and timers run for `ms`. */
const wait = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
});
afterEach(() => { act(() => { root.unmount(); }); box.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });

/** A read that answers when told to. */
function read<T>() {
  let answer: (value: T) => void = () => undefined, fail: () => void = () => undefined;
  const promise = new Promise<T>((resolve, reject) => { answer = resolve; fail = () => { reject(new Error("no")); }; });
  return { promise, answer: (value: T) => { answer(value); }, fail: () => { fail(); } };
}

describe("an issue is drawn whole (ADR 0188 §6)", () => {
  const drawn: boolean[] = [];
  function Part({ name, from, then }: { name: string; from: Promise<string>; then?: ReactNode }) {
    const query = useQuery({ queryKey: key("issue", "i", name), queryFn: () => from });
    return query.data === undefined ? null : <>{query.data}{then}</>;
  }
  function View({ children }: { children: ReactNode }) {
    const settled = useSettled({ id: "i" });
    drawn.push(settled);
    return <>{children}{settled ? "drawn" : "waiting"}</>;
  }
  beforeEach(() => { drawn.length = 0; });

  it("waits for the slowest read, and for the one that read leads to", async () => {
    const quick = read<string>(), slow = read<string>(), replies = read<string>();
    draw(<View><Part name="relations" from={quick.promise} /><Part name="comments" from={slow.promise} then={<Part name="replies" from={replies.promise} />} /></View>);
    await wait(10);
    quick.answer("a ");
    await wait(100);
    expect(box.textContent).toContain("waiting");
    slow.answer("b ");
    await wait(100);
    expect(box.textContent).toContain("waiting");
    replies.answer("c ");
    await wait(10);
    expect(box.textContent).toBe("a b c drawn");
  });

  it("is drawn before the first paint when everything is known", () => {
    client.setQueryData(key("issue", "i", "relations"), "a ");
    draw(<View><Part name="relations" from={new Promise(() => undefined)} /></View>);
    expect(box.textContent).toBe("a drawn");
  });

  it("takes a failed read as an answer, and gives up on one that hangs once the others are in", async () => {
    const failing = read<string>(), quick = read<string>();
    draw(<View><Part name="relations" from={failing.promise} /><Part name="children" from={quick.promise} /><Part name="plugin-links" from={new Promise(() => undefined)} /></View>);
    failing.fail();
    await wait(1000);
    quick.answer("a ");
    await wait(stalledAfter() - 10);
    expect(box.textContent).toContain("waiting");
    await wait(200);
    expect(box.textContent).toBe("a drawn");
  });

  it("waits for the code of a part, and for what is needed once all of it is drawn", async () => {
    const code = read<string>(), fonts = read<string>();
    const asked = vi.fn(() => asked.mock.calls.length === 1 ? fonts.promise : undefined);
    function Coded() { useLayoutEffect(() => { waitFor(code.promise); }, []); return null; }
    function Drawn() { return <><Coded />{useReads("view", () => false, asked) ? "drawn" : "waiting"}</>; }
    draw(<Drawn />);
    await wait(100);
    expect(asked).not.toHaveBeenCalled();
    code.fail();
    await wait(100);
    expect(asked).toHaveBeenCalledOnce();
    expect(box.textContent).toBe("waiting");
    fonts.answer("");
    await wait(10);
    expect(box.textContent).toBe("drawn");
  });

  it("waits longer for a read that hangs where reads are slow, and never for 5 seconds", () => {
    const usual = stalledAfter();
    readTook(700);
    expect(stalledAfter()).toBeGreaterThan(usual);
    readTook(60_000);
    expect(stalledAfter()).toBeLessThan(5000);
  });

  it("counts what the page shows, whichever part reads it", () => {
    expect(drawsIssue(key("issue", "i", "anything-new"), "i")).toBe(true);
    expect(drawsIssue(key("labels", "p"), "i")).toBe(true);
    expect(drawsIssue(key("agent-runs", "issue", "i"), "i")).toBe(true);
    // The "…" menu's items, and the page behind.
    expect(drawsIssue(key("issue", "i", "watch"), "i")).toBe(false);
    expect(drawsIssue(key("board", "v", "cards", "c"), "i")).toBe(false);
    expect(drawsIssue(key("agent-runs", "all"), "i")).toBe(false);
  });
});

it("knows an issue from the lists that hold all of it, in its newest version", () => {
  const issue = { id: "i", key: "ATL-1", projectId: "p", title: "One", description: { type: "doc" }, version: 1 };
  client.setQueryData(key("board", "v", "cards", "c"), { pages: [{ items: [issue, { ...issue, id: "j", key: "ATL-2" }] }] });
  client.setQueryData(key("issue", "parent", "children"), [{ ...issue, version: 3, title: "Three" }]);
  client.setQueryData(key("trash", "p"), { pages: [{ items: [{ ...issue, version: 9 }] }] });
  client.setQueryData(key("search", "one"), [{ id: "k", key: "ATL-3", name: "Three" }]);
  expect(knownIssue(client, place, "ATL-1")?.title).toBe("Three");
  expect(knownIssue(client, place, "j")?.key).toBe("ATL-2");
  expect(knownIssue(client, place, "ATL-3")).toBeUndefined();
});

describe("a part that comes after its issue was drawn", () => {
  const part = { isPending: true, isError: false, isFetching: true, fetchStatus: "fetching" as "fetching" | "paused", refetch: () => undefined };
  const Links = ({ query, items }: { query: typeof part; items: string[] }) => useLate("plugin links", query, items.length === 0) ?? items.join(", ");
  const shown = (query: Partial<typeof part>, items: string[] = [], on = true) => { draw(<PartsDrawn value={on}><Links query={{ ...part, ...query }} items={items} /></PartsDrawn>); return box.textContent; };
  const landed = { isPending: false, isFetching: false };

  it("keeps its line: loading, then a button that shows it", () => {
    shown({}, [], false);
    expect(shown({})).toBe("Loading plugin links…");
    expect(shown(landed, ["A", "B"])).toBe("Show plugin links");
    act(() => { box.querySelector("button")?.click(); });
    expect(box.textContent).toBe("A, B");
  });
  it("says that there is none, or that it could not be read", () => {
    shown({}, [], false);
    shown({});
    expect(shown(landed)).toBe("No plugin links here.");
    expect(shown({ ...landed, isError: true })).toContain("Plugin links could not be loaded.");
  });
  it("draws what is added to it after it landed with nothing (Y1-C4)", () => {
    shown({}, [], false);
    shown({});
    shown(landed);
    expect(shown(landed, ["A"])).toBe("A");
  });
  it("is not late while there is no connection (Y1-C7)", () => {
    shown({ fetchStatus: "paused" }, [], false);
    expect(shown({ fetchStatus: "paused" })).toBe("");
    expect(shown(landed, ["A"])).toBe("A");
  });
  it("draws itself when it was there in time, and when it comes to an issue already drawn", () => {
    shown({}, [], false);
    expect(shown(landed, ["A"])).toBe("A");
    act(() => { root.unmount(); });
    root = createRoot(box);
    expect(shown({})).toBe("");
    expect(shown(landed, ["A"])).toBe("A");
  });
});

describe("the page stays until the issue asked for is ready", () => {
  let held: ReturnType<typeof useHeldRoute>;
  const Main = () => { held = useHeldRoute(); return null; };
  beforeEach(() => {
    act(() => { history.replaceState(null, "", "/?workspace=w&project=p"); dispatchEvent(new PopStateEvent("popstate")); });
    draw(<Main />);
  });

  it("changes the address at once and the page when the issue is ready", () => {
    act(() => { navigate({ workspace: "w", project: "p", issue: "ATL-1" }); });
    expect(location.search).toContain("issue=ATL-1");
    expect([held.route.issue, held.opening]).toEqual([undefined, "issue ATL-1"]);
    act(() => { held.show(); });
    expect([held.route.issue, held.opening]).toEqual(["ATL-1", undefined]);
  });

  it("gives way to the issue's frame when that takes longer", async () => {
    act(() => { navigate({ workspace: "w", project: "p", issue: "ATL-1" }); });
    await wait(HOLD_MS - 1);
    expect(held.route.issue).toBeUndefined();
    await wait(1);
    expect([held.route.issue, held.opening]).toEqual(["ATL-1", undefined]);
  });

  it("stays a little longer while answers are still coming in, but not for good", async () => {
    act(() => { navigate({ workspace: "w", project: "p", issue: "ATL-1" }); });
    for (let at = 0; at < HOLD_MAX_MS - 100; at += 100) { await wait(100); readTook(10); }
    expect(held.route.issue).toBeUndefined();
    for (let at = 0; at < 200; at += 50) { await wait(50); readTook(10); }
    expect(held.route.issue).toBe("ATL-1");
  });

  it("leaves no entry in the history for an issue nobody saw", () => {
    const before = history.length;
    act(() => { navigate({ workspace: "w", project: "p", issue: "ATL-1" }); });
    act(() => { navigate({ workspace: "w", project: "p", issue: "ATL-2" }); });
    expect(history.length).toBe(before + 1);
    expect(held.opening).toBe("issue ATL-2");
    act(() => { held.show(); });
    act(() => { navigate({ workspace: "w", project: "p", issue: "ATL-3" }); });
    expect(history.length).toBe(before + 2);
    act(() => { navigate({ workspace: "w", page: "inbox" }); });
    expect(history.length).toBe(before + 2);
    expect([held.route.issue, held.route.page, held.opening]).toEqual(["ATL-2", undefined, "/?workspace=w&page=inbox"]);
    act(() => { held.show(); });
    expect([held.route.issue, held.route.page, held.opening]).toEqual([undefined, "inbox", undefined]);
  });

  it("is called off with Escape", async () => {
    act(() => { navigate({ workspace: "w", project: "p", issue: "ATL-1" }); });
    const back = vi.spyOn(history, "back").mockImplementation(() => undefined);
    act(() => { dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true })); });
    expect(back).toHaveBeenCalledOnce();
    // A second press before the browser is back, or the end of the hold, does not go back once more.
    act(() => { dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true })); });
    await wait(HOLD_MS);
    expect(back).toHaveBeenCalledOnce();
    expect(held.route.issue).toBeUndefined();
    back.mockRestore();
  });

  it("goes back to the issue on screen when a step to its sibling is called off", () => {
    act(() => { navigate({ workspace: "w", project: "p", issue: "ATL-1" }); });
    act(() => { held.show(); });
    act(() => { navigate({ workspace: "w", project: "p", issue: "ATL-2" }, true); });
    act(() => { dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true })); });
    expect(location.search).toContain("issue=ATL-1");
    expect([held.route.issue, held.opening]).toEqual(["ATL-1", undefined]);
  });

  it("is called off by a dialog opened from the page that stays: hidden with it, the dialog would still take every press (Y1-C1)", async () => {
    const main = document.body.appendChild(document.createElement("main"));
    main.id = "main-content";
    // Open before the press, it is not the person going on to something else.
    main.innerHTML = "<dialog open></dialog>";
    const back = vi.spyOn(history, "back").mockImplementation(() => undefined);
    act(() => { navigate({ workspace: "w", project: "p", issue: "ATL-1" }); });
    act(() => { held.show(); });
    expect([held.route.issue, back.mock.calls.length]).toEqual(["ATL-1", 0]);
    act(() => { navigate({ workspace: "w", page: "inbox" }); });
    main.append(Object.assign(document.createElement("dialog"), { open: true }));
    // Neither the next view being ready nor the end of the hold takes the page away.
    act(() => { held.show(); });
    await wait(HOLD_MS);
    expect(held.route.issue).toBe("ATL-1");
    expect(back).toHaveBeenCalledOnce();
    back.mockRestore();
    main.remove();
  });

  it("holds every other page, and passes on at once what the page itself is asked for", async () => {
    act(() => { navigate({ workspace: "w", project: "p", tab: "issues" }); });
    expect([held.route.tab, held.opening]).toEqual([undefined, "/?workspace=w&project=p&tab=issues"]);
    await wait(HOLD_MS);
    expect(held.route.tab).toBe("issues");
    act(() => { navigate({ workspace: "w", project: "p", tab: "issues", sort: "newest", mode: "active" }); });
    expect([held.route.sort, held.route.mode, held.opening]).toEqual(["newest", "active", undefined]);
    // An item of Settings opens under its list, where something may have been typed.
    expect(pageOf({ workspace: "w", settings: "projects", item: "p" })).toBe(pageOf({ workspace: "w", settings: "projects" }));
    expect(pageOf({ workspace: "w", project: "p", tab: "board" })).toBe(pageOf({ workspace: "w", project: "p" }));
  });

  it("goes back to the page on screen when its own link is pressed, and does not put it in the history twice (Y3-C7)", () => {
    act(() => { navigate({ workspace: "w", page: "inbox" }); });
    const back = vi.spyOn(history, "back").mockImplementation(() => undefined);
    act(() => { navigate({ workspace: "w", project: "p" }); });
    expect(back).toHaveBeenCalledOnce();
    expect(location.search).toContain("inbox");
    back.mockRestore();
  });

  it("is over only when the one that holds the page says so, not when a page that gets ready has a hold of its own (Y3-C6)", () => {
    act(() => { navigate({ workspace: "w", page: "inbox" }); });
    const Inner = () => { useKept("a", "a", { hold: () => false }); return null; };
    draw(<><Main /><Inner /></>);
    expect(isAhead()).toBe(true);
    const then = vi.fn();
    whenHere(then);
    expect(then).not.toHaveBeenCalled();
    act(() => { held.show(); });
    expect(then).toHaveBeenCalledOnce();
  });

  it("closes an issue at once over the page that is under it", () => {
    act(() => { navigate({ workspace: "w", project: "p", issue: "ATL-1" }); });
    act(() => { held.show(); });
    act(() => { navigate({ workspace: "w", project: "p" }, true); });
    expect([held.route.issue, held.opening]).toEqual([undefined, undefined]);
  });
});

describe("a page that is made for itself (PageLayer)", () => {
  it("waits for its own reads and its code, not for those of the page before it", async () => {
    const own = read<string>(), code = read<boolean>();
    const place = { current: box.appendChild(document.createElement("div")) };
    const ready = vi.fn(), drawn = vi.fn();
    const Rows = ({ name, from }: { name: string; from: Promise<string> }) => <>{useQuery({ queryKey: key(name), queryFn: () => from }).data ?? "…"}</>;
    const page = (shown: boolean) => <><Rows name="former" from={new Promise(() => undefined)} />
      <PageLayer name="next" code={{ isHere: () => false, preload: () => code.promise }} title={undefined} loading="Loading page…" first={false} shown={shown} place={place} onReady={ready} onDrawn={drawn}>
        <Rows name="next" from={own.promise} /></PageLayer></>;
    draw(page(false));
    code.answer(true);
    await wait(10);
    expect(ready).not.toHaveBeenCalled();
    own.answer("rows");
    await wait(10);
    expect(ready).toHaveBeenCalledOnce();
    // Not in the document before it is shown, and then in the same frame.
    expect(place.current.textContent).toBe("");
    draw(page(true));
    expect(place.current.textContent).toBe("rows");
    expect(drawn).toHaveBeenCalledOnce();
  });

  it("is one loader when it is shown before it is complete, and is not taken away again by a later read", async () => {
    const first = read<string>();
    const place = { current: box.appendChild(document.createElement("div")) };
    const Page = ({ what }: { what: string }) => <>{useQuery({ queryKey: key(what), queryFn: () => what === "a" ? first.promise : new Promise<string>(() => undefined) }).data ?? "none"}</>;
    const layer = (what: string) => <PageLayer name="next" code={undefined} title={undefined} loading="Loading page…" first={false} shown place={place} onReady={() => undefined} onDrawn={() => undefined}><Page what={what} /></PageLayer>;
    draw(layer("a"));
    expect(box.querySelectorAll("[role=status]").length).toBe(1);
    expect(place.current.textContent).toBe("");
    first.answer("rows");
    await wait(10);
    expect(place.current.textContent).toBe("rows");
    expect(box.querySelector("[role=status]")).toBeNull();
    draw(layer("b"));
    expect(place.current.textContent).toBe("none");
  });
});

it("lets rows stand for others only while something can come: not after a failure, and not for good (Y3-C1)", async () => {
  let stands = false;
  const List = ({ drawn, failed }: { drawn: boolean; failed: boolean }) => { stands = useStands(drawn, failed); return null; };
  const list = (drawn: boolean, failed = false) => { draw(<List drawn={drawn} failed={failed} />); return stands; };
  expect(list(false)).toBe(false);
  expect(list(true)).toBe(true);
  expect(list(false)).toBe(true);
  await wait(STANDS_MS - 1);
  expect(stands).toBe(true);
  await wait(1);
  expect(stands).toBe(false);
  expect(list(true)).toBe(true);
  expect(list(false, true)).toBe(false);
});

it("takes the keyboard from rows that wait for others, and gives focus back if they stay (Y3-C5)", () => {
  const List = ({ waits }: { waits: boolean }) => <section {...useStill(waits)}><button>Filter</button><div className="issue-list"><a href="/">A row</a></div></section>;
  draw(<List waits={false} />);
  const rows = box.querySelector<HTMLElement>(".issue-list");
  draw(<List waits />);
  expect(rows?.inert).toBe(true);
  draw(<List waits={false} />);
  expect(rows?.inert).toBe(false);
});

it("keeps the rows that are there until the ones asked for now are ready", () => {
  const rows = (ready: boolean, text: string) => { draw(<Stays ready={ready}>{text}</Stays>); return box.textContent; };
  expect(rows(true, "newest first")).toBe("newest first");
  expect(rows(false, "")).toBe("newest first");
  expect(rows(true, "oldest first")).toBe("oldest first");
});

describe("the navigator while the app loads", () => {
  it("starts Your projects as the navigator will: folded in the phone menu, except on a project's page", async () => {
    let phone = true;
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: phone && query === "(max-width: 650px)", addEventListener: () => undefined, removeEventListener: () => undefined }));
    const { ShellOutline } = await import("./Shell.tsx");
    const starts = (route: Route) => {
      draw(<PageRoute value={route}><ShellOutline /></PageRoute>);
      return [box.querySelector(".nav-group-toggle")?.getAttribute("aria-expanded"), box.querySelectorAll(".nav-project-row").length];
    };
    expect(starts({})).toEqual(["false", 0]);
    expect(starts({ workspace: "w", page: "home" })).toEqual(["false", 0]);
    expect(starts({ workspace: "w", project: "p" })).toEqual(["true", 3]);
    phone = false;
    expect(starts({})).toEqual(["true", 3]);
  });
});

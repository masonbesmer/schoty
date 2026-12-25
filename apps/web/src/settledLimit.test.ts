// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useFirstLoad } from "./admin/firstLoad.ts";
import { LOOKUP_LIMIT_MS, useLookups, type Lookup } from "./settled.ts";

// A page that waits for names, one of which never comes: it is drawn without it after the limit, not never.
const answer: Lookup = { data: "names", isFetched: true, isFetching: false, fetchStatus: "idle", refetch: () => undefined };
const hanging: Lookup = { data: undefined, isFetched: false, isFetching: true, fetchStatus: "fetching", refetch: () => undefined };

let root: Root;
let shown = "";
// One component for every drawing, so that the page is the same one from one to the next.
const Page = ({ use }: { use: () => string }) => { shown = use(); return null; };
const draw = (use: () => string) => { act(() => { root.render(createElement(Page, { use })); }); };
const wait = (ms: number) => { act(() => { vi.advanceTimersByTime(ms); }); };

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  root = createRoot(document.createElement("div"));
});
afterEach(() => { act(() => { root.unmount(); }); vi.useRealTimers(); vi.unstubAllGlobals(); });

it("shows a page without a name lookup that never answers after the limit, and fills it in when it does", () => {
  const page = (lookups: Lookup[], known = true, visit = "") => () => {
    const { settled, missing } = useLookups(lookups, known, visit);
    return settled ? `page with ${lookups.map((query) => typeof query.data === "string" ? query.data : "-").join(" ")}${missing ? ", some missing" : ""}` : "loader";
  };
  // The time runs from when the page knows what it waits for.
  draw(page([hanging], false));
  wait(LOOKUP_LIMIT_MS);
  expect(shown).toBe("loader");
  draw(page([answer, hanging]));
  wait(LOOKUP_LIMIT_MS - 1);
  expect(shown).toBe("loader");
  wait(1);
  // Still on its way, so not reported as failed.
  expect(shown).toBe("page with names -");
  draw(page([answer, answer]));
  expect(shown).toBe("page with names names");
  // Another list waits anew.
  draw(page([hanging], true, "sorted"));
  expect(shown).toBe("loader");
  wait(LOOKUP_LIMIT_MS);
  expect(shown).toBe("page with -");
});

it("counts the limit once for a lookup, whatever the page is asked for meanwhile (REV3-3)", () => {
  const page = (visit: string, names: string[], known = true) => () => useLookups(names.map(() => hanging), known, visit, names).settled ? "page" : "loader";
  draw(page("newest", ["people"]));
  wait(LOOKUP_LIMIT_MS - 1000);
  // Sorted anew, with the issues themselves on their way for a while: the time that was waited still counts.
  draw(page("oldest", [], false));
  wait(LOOKUP_LIMIT_MS);
  draw(page("oldest", ["people"]));
  expect(shown).toBe("loader");
  wait(1000);
  expect(shown).toBe("page");
  draw(page("newest", ["people"]));
  expect(shown).toBe("page");
  // A lookup that this list is the first to need has its own time.
  draw(page("filtered", ["people", "labels"]));
  expect(shown).toBe("loader");
  wait(LOOKUP_LIMIT_MS - 1);
  expect(shown).toBe("loader");
  wait(1);
  expect(shown).toBe("page");
});

it("opens a settings page after the limit when one of its parts never answers", () => {
  const loaded = { isLoading: false, failureCount: 0 }, stuck = { isLoading: true, failureCount: 0 };
  draw(() => useFirstLoad(loaded, stuck) ? "loader" : "page");
  wait(LOOKUP_LIMIT_MS - 1);
  expect(shown).toBe("loader");
  wait(1);
  expect(shown).toBe("page");
});

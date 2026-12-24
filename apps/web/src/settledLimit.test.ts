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
const draw = (use: () => string) => {
  const Page = () => { shown = use(); return null; };
  act(() => { root.render(createElement(Page)); });
};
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

it("opens a settings page after the limit when one of its parts never answers", () => {
  const loaded = { isLoading: false, failureCount: 0 }, stuck = { isLoading: true, failureCount: 0 };
  draw(() => useFirstLoad(loaded, stuck) ? "loader" : "page");
  wait(LOOKUP_LIMIT_MS - 1);
  expect(shown).toBe("loader");
  wait(1);
  expect(shown).toBe("page");
});

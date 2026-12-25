// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { rebase, useEdits } from "./edits.ts";

// What a workflow's draft form does with a version it did not expect (admin/Workflows.tsx).
type Draft = { name: string; def: { statuses: string[] } };
const draft = (name: string, ...statuses: string[]): Draft => ({ name, def: { statuses } });
let root: Root;
let edits: ReturnType<typeof useEdits<Draft>>;
const Form = ({ version, current, seen }: { version: number; current: Draft; seen: (now: typeof edits) => void }) => { seen(useEdits(version, current)); return null; };
/** What the last fetch says. */
const held = (version: number, current: Draft) => { act(() => { root.render(createElement(Form, { version, current, seen: (now) => { edits = now; } })); }); };
const type = (value: Draft) => { act(() => { edits.set(value); }); };
const now = () => ({ value: edits.value, version: edits.version, behind: edits.behind, missed: edits.missed });

beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); root = createRoot(document.createElement("div")); });
afterEach(() => { act(() => { root.unmount(); }); vi.unstubAllGlobals(); });

it("goes on from a newer draft that an untouched form was not saved over (REV3-1)", () => {
  held(1, draft("Flow", "To do"));
  held(2, draft("Flow", "Theirs"));
  expect(now()).toEqual({ value: draft("Flow", "Theirs"), version: 2, behind: false, missed: false });
  type(draft("Flow", "Theirs", "Mine"));
  expect(now()).toEqual({ value: draft("Flow", "Theirs", "Mine"), version: 2, behind: false, missed: false });
});

it("keeps what is typed when only a setting of the workflow changed, and says so if a save met that (REV3-2)", () => {
  held(1, draft("Flow", "To do"));
  type(draft("Flow", "Mine"));
  held(2, draft("Flow", "To do"));
  expect(now()).toEqual({ value: draft("Flow", "Mine"), version: 2, behind: false, missed: false });
  // Another tab's change of the setting, met by a save before it was heard of.
  held(3, draft("Flow", "To do"));
  act(() => { edits.refused(3, "This workflow"); });
  expect(now()).toEqual({ value: draft("Flow", "Mine"), version: 3, behind: false, missed: true });
});

it("still catches a draft someone else saved, until it is loaded", () => {
  held(1, draft("Flow", "To do"));
  type(draft("Flow", "Mine"));
  held(2, draft("Flow", "Theirs"));
  expect(now()).toEqual({ value: draft("Flow", "Mine"), version: 1, behind: true, missed: false });
  act(() => { edits.load(); });
  expect(now()).toEqual({ value: draft("Flow", "Theirs"), version: 2, behind: false, missed: false });
});

it("holds on to what is typed when the draft is gone", () => {
  held(4, draft("Flow", "To do"));
  type(draft("Flow", "Mine"));
  held(0, draft("Flow"));
  expect(now()).toEqual({ value: draft("Flow", "Mine"), version: 4, behind: false, missed: false });
});

it("puts both changes together where the form can, and otherwise asks", () => {
  const state = { version: 1, base: ["a"], value: ["a", "mine"] };
  const merge = (_base: string[], mine: string[], theirs: string[]) => theirs.includes("no") ? undefined : [...theirs, ...mine.filter((item) => !theirs.includes(item))];
  expect(rebase(state, 2, ["a", "theirs"], merge)).toEqual({ version: 2, base: ["a", "theirs"], value: ["a", "theirs", "mine"] });
  expect(rebase(state, 2, ["no"], merge)).toBe(state);
  expect(rebase(state, 2, ["a", "theirs"])).toBe(state);
});

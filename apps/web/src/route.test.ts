import { describe, expect, it } from "vitest";
import { guardLeave, held, plainClick, startsDay } from "./route.ts";

describe("the pages a visit starts on (SHELL-03)", () => {
  it("are My work and the workspace's landing page, whatever issue is open over them", () => {
    expect(startsDay({ workspace: "w", page: "home" })).toBe(true);
    expect(startsDay({ workspace: "w" })).toBe(true);
    expect(startsDay({ workspace: "w", issue: "ATL-1" })).toBe(true);
  });
  it("are no other page", () => {
    for (const route of [{ page: "inbox" }, { project: "p" }, { view: "v" }, { settings: "projects" }, { q: "x" }] as const) {
      expect(startsDay({ workspace: "w", ...route })).toBe(false);
    }
  });
});

const click = (over: Partial<Parameters<typeof plainClick>[0]> = {}) =>
  ({ button: 0, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, defaultPrevented: false, ...over });

describe("in-app links (A04-2)", () => {
  it("takes over only a plain left click", () => {
    expect(plainClick(click())).toBe(true);
    expect(plainClick(click({ ctrlKey: true }))).toBe(false);
    expect(plainClick(click({ metaKey: true }))).toBe(false);
    expect(plainClick(click({ shiftKey: true }))).toBe(false);
    expect(plainClick(click({ altKey: true }))).toBe(false);
    expect(plainClick(click({ button: 1 }))).toBe(false);
    expect(plainClick(click({ defaultPrevented: true }))).toBe(false);
  });
});

describe("leave guards (A06-4)", () => {
  it("lets a guard keep the page and leave later, and forgets it once removed", () => {
    let asked = 0;
    let leave: (() => void) | undefined;
    const remove = guardLeave((to, go) => { if (to.project === "p") return false; asked++; leave = go; return true; });
    let left = 0;
    expect(held({ workspace: "w", project: "p", mode: "backlog" }, () => { left++; })).toBe(false);
    expect(held({ workspace: "w", page: "inbox" }, () => { left++; })).toBe(true);
    expect(asked).toBe(1);
    expect(left).toBe(0);
    leave?.();
    expect(left).toBe(1);
    remove();
    expect(held({ workspace: "w", page: "inbox" }, () => { left++; })).toBe(false);
  });
});

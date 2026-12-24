import { describe, expect, it } from "vitest";
import { clearOf, fit, pinnedTop, sliver, typeAhead } from "./overlay.ts";

describe("fit", () => {
  it("keeps a menu or popover between two edges", () => {
    expect(fit(100, 50, 8, 382)).toBe(100);
    expect(fit(360, 50, 8, 382)).toBe(332);
    expect(fit(-20, 50, 8, 382)).toBe(8);
  });
  it("starts what is larger than the room at the near edge, so its top can be read (P15-003)", () => {
    expect(fit(200, 700, 8, 382)).toBe(8);
  });
});

describe("sliver", () => {
  const over = { left: 100, top: 100, right: 300, bottom: 400 };
  const at = (left: number, top: number, width: number, height: number) => ({ left, top, right: left + width, bottom: top + height });
  it("is a control the popover leaves too little of to aim at", () => {
    expect(sliver(at(94, 200, 44, 44), over)).toBe(true);
    expect(sliver(at(200, 85, 90, 32), over)).toBe(true);
  });
  it("is not one beside it, wholly under it, or with 24px left", () => {
    expect(sliver(at(40, 200, 44, 44), over)).toBe(false);
    expect(sliver(at(150, 200, 44, 44), over)).toBe(false);
    expect(sliver(at(70, 200, 60, 44), over)).toBe(false);
  });
});

describe("clearOf (a menu that does not fit under its button, R02b-22)", () => {
  const area = { left: 0, top: 0, right: 1440, bottom: 900 };
  const button = (top: number, left = 1377) => ({ left, top, right: left + 28, bottom: top + 25 });
  it("opens above the button when there is room", () => {
    expect(clearOf(button(700), 174, 300, area)).toEqual({ top: 396 });
  });
  it("opens beside the button, towards the start, when it fits neither below nor above", () => {
    expect(clearOf(button(547), 174, 556, area)).toEqual({ left: 1199, top: 547 });
  });
  it("opens after the button when the start side has no room", () => {
    expect(clearOf(button(547, 40), 174, 556, area)).toEqual({ left: 72, top: 547 });
  });
  it("gives up where nothing fits (a phone): the caller keeps the menu on screen", () => {
    expect(clearOf({ left: 150, top: 400, right: 194, bottom: 444 }, 300, 600, { left: 0, top: 0, right: 390, bottom: 844 })).toBeUndefined();
  });
});

describe("typeAhead (R04b-22)", () => {
  const items = ["Open", "Open in new tab", "Change status…", "Priority…", "Milestone…", "Move to project…", "Move to trash…"];
  it("goes to the next item that starts with the letter, whatever its case", () => {
    expect(typeAhead(items, 0, "m")).toBe(4);
    expect(typeAhead(items, 4, "M")).toBe(5);
  });
  it("wraps around, and comes back to the only match", () => {
    expect(typeAhead(items, 6, "m")).toBe(4);
    expect(typeAhead(items, 3, "p")).toBe(3);
  });
  it("finds nothing for a letter no item starts with, or with nothing focused yet starts from the top", () => {
    expect(typeAhead(items, 0, "z")).toBe(-1);
    expect(typeAhead(items, -1, "o")).toBe(0);
  });
});

describe("pinnedTop (a dialog keeps its top, R02b-37)", () => {
  it("stays where it opened while the dialog fits under it", () => {
    expect(pinnedTop(104, 692, 900, 16)).toBe(104);
    expect(pinnedTop(104, 400, 900, 16)).toBe(104);
  });
  it("moves up only by what it takes to stay in the window, and not above the edge", () => {
    expect(pinnedTop(104, 800, 900, 16)).toBe(84);
    expect(pinnedTop(104, 2000, 900, 16)).toBe(16);
  });
  it("leaves a dialog that opened above the edge where it was", () => {
    expect(pinnedTop(8, 2000, 900, 16)).toBe(8);
  });
});

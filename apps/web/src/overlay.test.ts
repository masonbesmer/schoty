import { describe, expect, it } from "vitest";
import { fit, sliver } from "./overlay.ts";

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

import { describe, expect, it } from "vitest";
import { fit } from "./overlay.ts";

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

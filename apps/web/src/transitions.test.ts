import { describe, expect, it } from "vitest";
import { waitsForBox } from "./Transitions.tsx";

describe("the open-blockers box over the status changes (R03-11)", () => {
  const defined = { transitionId: "t" }, direct = { toStatus: "s" };
  it("holds a defined transition back until it is ticked", () => {
    expect(waitsForBox(defined, true, false)).toBe(true);
    expect(waitsForBox(defined, true, true)).toBe(false);
  });
  it("leaves a direct move, a change that is off anyway and an issue without blockers alone", () => {
    expect(waitsForBox(direct, true, false)).toBe(false);
    expect(waitsForBox(undefined, true, false)).toBe(false);
    expect(waitsForBox(defined, false, false)).toBe(false);
  });
});

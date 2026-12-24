import { describe, expect, it } from "vitest";
import { fitLabels } from "./labelFit.ts";

// Labels of 60, 40 and 80px, 10px apart, in 14px text: "+n" takes 2 × .66 × 14 = 18.48px and a gap.
const fit = (room: number, total = 3) => fitLabels([60, 40, 80], total, room, 10, 14);

describe("the labels a row has room for (REV2-2)", () => {
  it("shows all of them where they fit exactly, also with a rounding of the browser's", () => {
    expect(fit(200)).toBe(3);
    expect(fit(199.7)).toBe(3);
  });
  it("keeps those that fit beside the +n for the rest", () => {
    expect(fit(199)).toBe(2);
    expect(fit(138)).toBe(2);
    expect(fit(137)).toBe(1);
    expect(fit(88)).toBe(1);
  });
  it("shows only the +n when not even the first one fits beside it", () => {
    expect(fit(87)).toBe(0);
    expect(fit(-20)).toBe(0);
  });
  it("makes room for the +n of labels past the row's limit, and for its second digit", () => {
    expect(fit(200, 5)).toBe(2);
    expect(fit(229, 5)).toBe(3);
    expect(fit(229, 13)).toBe(2);
  });
  it("has nothing to do without labels", () => { expect(fitLabels([], 0, 100, 10, 14)).toBe(0); });
});

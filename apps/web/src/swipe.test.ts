import { describe, expect, it } from "vitest";
import { nearestColumn } from "./swipe.ts";

describe("nearestColumn", () => {
  it("picks the column at the snap line", () => {
    expect(nearestColumn([0, 322, 644])).toBe(0);
    expect(nearestColumn([-322, 0, 322])).toBe(1);
  });

  it("picks the nearer one mid-swipe", () => {
    expect(nearestColumn([-100, 222, 544])).toBe(0);
    expect(nearestColumn([-200, 122, 444])).toBe(1);
  });

  it("counts the last column as in view at the end of the range, where it cannot reach the line", () => {
    expect(nearestColumn([-644, -322, 24])).toBe(2);
  });

  it("has no column on an empty board", () => {
    expect(nearestColumn([])).toBe(-1);
  });
});

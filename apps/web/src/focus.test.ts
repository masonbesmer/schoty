import { describe, expect, it } from "vitest";
import { firstLoaded } from "./focus.ts";

describe("where focus goes after Load more (R02b-17)", () => {
  it("goes to the first new row of a list that only grew at its end", () => {
    expect(firstLoaded(["a", "b"], ["a", "b", "c", "d"])).toEqual({ row: "c", spread: false, count: 2 });
  });
  it("goes on under the last row when the new ones are spread over groups", () => {
    expect(firstLoaded(["a", "b"], ["a", "x", "b", "y", "z"])).toEqual({ row: "y", spread: true, count: 3 });
  });
  it("stays on the last row when nothing came after it", () => {
    expect(firstLoaded(["a", "b"], ["x", "a", "b"])).toEqual({ row: "b", spread: true, count: 1 });
  });
  it("goes nowhere when no row came (a failed load, or only folded groups grew)", () => {
    expect(firstLoaded(["a", "b"], ["a", "b"])).toEqual({ row: undefined, spread: false, count: 0 });
  });
  it("takes the first new row when there was none before, or the last one is gone", () => {
    expect(firstLoaded([], ["a"])).toEqual({ row: "a", spread: false, count: 1 });
    expect(firstLoaded(["a"], ["b", "c"])).toEqual({ row: "b", spread: false, count: 2 });
  });
});

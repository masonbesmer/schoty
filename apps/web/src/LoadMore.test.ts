import { describe, expect, it } from "vitest";
import { remaining } from "./LoadMore.tsx";

describe("remaining (ADR 0210: how many a Show n more brings)", () => {
  it("is what is left, at most a page", () => {
    expect(remaining(120, 50, 50)).toBe(50);
    expect(remaining(53, 50, 50)).toBe(3);
    expect(remaining(50, 50, 50)).toBe(0);
  });
  it("never goes below nothing, and guesses nothing without a total", () => {
    expect(remaining(40, 50, 50)).toBe(0);
    expect(remaining(undefined, 50, 50)).toBeUndefined();
  });
});

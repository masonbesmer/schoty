import { describe, expect, it } from "vitest";
import { accents, contrast, isAccent, surfaces } from "./accent.ts";

describe("accent tokens", () => {
  it("covers every accent of the API", () => {
    expect(Object.keys(accents)).toEqual(["blue", "purple", "pink", "red", "orange", "green", "teal", "graphite"]);
    expect(isAccent("teal")).toBe(true);
    expect(isAccent("gold")).toBe(false);
    expect(isAccent("toString")).toBe(false);
    expect(isAccent(undefined)).toBe(false);
  });

  it("computes WCAG contrast", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrast("#777777", "#777777")).toBe(1);
  });

  for (const [name, accent] of Object.entries(accents)) {
    for (const mode of ["light", "dark"] as const) {
      it(`${name} keeps AA contrast in ${mode} mode`, () => {
        const pair = accent[mode];
        for (const surface of surfaces[mode]) expect(contrast(pair.accent, surface), `${pair.accent} on ${surface}`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(pair.accent, pair.onAccent)).toBeGreaterThanOrEqual(4.5);
      });
    }
  }
});

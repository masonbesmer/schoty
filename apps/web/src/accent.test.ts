import { readFileSync } from "node:fs";
import { tint } from "@schoty/design-tokens";
import { describe, expect, it } from "vitest";
import { accents, contrast, isAccent, surfaces } from "./accent.ts";

const css = readFileSync(new URL("../../../packages/design-tokens/src/tokens.css", import.meta.url), "utf8");
const ink = { light: "#1b1f27", dark: "#e6e8ec" };
const panel = { light: "#ffffff", dark: "#181a1f" };
const hover = { light: ["#0f172a", .05], dark: ["#e2e8f0", .06] } as const;
/** The accent's share of a color-mix() token in tokens.css, so the test follows a change there. */
const share = (name: string) => {
  const found = new RegExp(`--${name}: color-mix\\(in srgb, var\\(--accent\\) (\\d+)%`).exec(css)?.[1];
  if (!found) throw new Error(`missing token --${name}`);
  return Number(found) / 100;
};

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
      it(`${name} keeps AA contrast on its own tints in ${mode} mode`, () => {
        const { accent: colour } = accent[mode];
        const text = tint(colour, share("accent-text"), ink[mode]);
        const grounds = [tint(colour, share("accent-tint"), panel[mode]), ...surfaces[mode].map((surface) => tint(colour, share("accent-subtle"), surface))];
        for (const ground of grounds) {
          expect(contrast(text, ground), `${text} on ${ground}`).toBeGreaterThanOrEqual(4.5);
          expect(contrast(text, tint(hover[mode][0], hover[mode][1], ground)), `${text} on ${ground}, hovered`).toBeGreaterThanOrEqual(4.5);
        }
      });
      it(`${name} links keep AA contrast on a hovered row, and selected text on the selection, in ${mode} mode`, () => {
        const { accent: colour } = accent[mode];
        expect(contrast(colour, tint(hover[mode][0], hover[mode][1], panel[mode]))).toBeGreaterThanOrEqual(4.5);
        expect(contrast(ink[mode], tint(colour, share("selection"), panel[mode]))).toBeGreaterThanOrEqual(4.5);
      });
    }
  }
});

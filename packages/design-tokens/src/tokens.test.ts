import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { categories, contrast, defaultStatusColor, onColor } from "./color.ts";

const css = readFileSync(new URL("tokens.css", import.meta.url), "utf8");

/** The light and dark values of a light-dark() token in tokens.css. */
function pair(name: string): [string, string] {
  const match = new RegExp(`--${name}: light-dark\\((#[0-9a-f]{6}), (#[0-9a-f]{6})\\);`).exec(css);
  if (!match?.[1] || !match[2]) throw new Error(`missing token --${name}`);
  return [match[1], match[2]];
}

describe("status category tokens", () => {
  for (const category of categories) {
    const background = pair(`status-${category}-bg`);
    const text = pair(`status-${category}-fg`);
    (["light", "dark"] as const).forEach((mode, at) => {
      it(`${category} text keeps AA contrast on its background in ${mode} mode`, () => {
        expect(contrast(text[at] ?? "", background[at] ?? "")).toBeGreaterThanOrEqual(4.5);
      });
    });
  }

  it("matches the server's default workflow colours", () => {
    const go = readFileSync(new URL("../../../apps/server/internal/workflow/definition.go", import.meta.url), "utf8");
    for (const category of categories) expect(go).toContain(`Category: "${category}", Color: "${defaultStatusColor[category]}"`);
  });
});

describe("input edges", () => {
  const panel = pair("panel");
  const edge = pair("input-line");
  (["light", "dark"] as const).forEach((mode, at) => {
    it(`--input-line keeps 3:1 non-text contrast on --panel in ${mode} mode`, () => {
      expect(contrast(edge[at] ?? "", panel[at] ?? "")).toBeGreaterThanOrEqual(3);
    });
  });
});

describe("custom workflow colours", () => {
  it("get black or white text with AA contrast", () => {
    for (let value = 0; value < 0x1000000; value += 0x0f0f0f) {
      const fill = `#${value.toString(16).padStart(6, "0")}`;
      expect(contrast(onColor(fill), fill), fill).toBeGreaterThanOrEqual(4.5);
    }
    expect(onColor("#2563eb")).toBe("#ffffff");
    expect(onColor("#facc15")).toBe("#000000");
  });
});

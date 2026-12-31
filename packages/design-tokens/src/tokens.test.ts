import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { categories, contrast, defaultStatusColor, onColor, tint } from "./color.ts";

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

const modes = ["light", "dark"] as const;
/** The notice grounds (ux/Notice.tsx): text sits on them, rows do not. */
const tints = ["notice", "danger-subtle", "warn-subtle", "success-subtle"];
/** Every surface text and controls sit on, in tokens.css. */
const surfaces = ["canvas", "bg", "panel", "raised-bg", "overlay-bg", "sunken", "lane", "notice", "danger-subtle", "warn-subtle", "success-subtle"];
/** A light-dark(rgb(r g b / a), …) wash as [colour, alpha] per mode. */
const wash = (name: string) => {
  const found = [...(new RegExp(`--${name}: light-dark\\((.*)\\);`).exec(css)?.[1] ?? "").matchAll(/rgb\((\d+) (\d+) (\d+) \/ (\.\d+)\)/gu)];
  if (found.length !== 2) throw new Error(`missing token --${name}`);
  return found.map((m) => [`#${m.slice(1, 4).map((n) => Number(n).toString(16).padStart(2, "0")).join("")}`, Number(m[4])] as const);
};

describe("control edges", () => {
  const edge = pair("control-line");
  it("--input-line is --control-line", () => { expect(css).toContain("--input-line: var(--control-line);"); });
  modes.forEach((mode, at) => {
    it.each(surfaces)(`--control-line keeps 3:1 non-text contrast on --%s in ${mode} mode`, (surface) => {
      expect(contrast(edge[at] ?? "", pair(surface)[at] ?? "")).toBeGreaterThanOrEqual(3);
    });
  });
});

describe("text on surfaces and tints", () => {
  modes.forEach((mode, at) => {
    const on = (surface: string, name?: "hover" | "pressed") => {
      const base = pair(surface)[at] ?? "";
      const [colour, alpha] = (name && wash(name)[at]) ?? ["", 0];
      return name ? tint(colour, alpha, base) : base;
    };
    for (const text of ["ink", "muted", "faint", "danger", "warn", "success"]) {
      it(`--${text} keeps AA contrast on every surface in ${mode} mode`, () => {
        for (const surface of surfaces) expect(contrast(pair(text)[at] ?? "", on(surface)), surface).toBeGreaterThanOrEqual(4.5);
      });
      // Nothing lists rows on the notice tints, so they take no hover.
      it(`--${text} keeps AA contrast on a hovered row in ${mode} mode`, () => {
        for (const surface of surfaces.filter((s) => !tints.includes(s))) expect(contrast(pair(text)[at] ?? "", on(surface, "hover")), surface).toBeGreaterThanOrEqual(4.5);
      });
    }
    // Tertiary text steps up to --muted on a pressed row (tokens.css).
    for (const text of ["ink", "muted", "danger", "success"]) {
      it(`--${text} keeps AA contrast on a pressed row in ${mode} mode`, () => {
        for (const surface of surfaces.filter((s) => !tints.includes(s))) expect(contrast(pair(text)[at] ?? "", on(surface, "pressed")), surface).toBeGreaterThanOrEqual(4.5);
      });
    }
    it(`the editor's text colours keep AA contrast on the panel, a comment's hover and the highlight in ${mode} mode`, () => {
      for (const colour of ["red", "orange", "yellow", "green", "blue", "purple", "grey"]) {
        const text = pair(`text-${colour}`)[at] ?? "";
        for (const ground of [on("panel"), on("overlay-bg"), on("panel", "hover"), pair("mark")[at] ?? ""]) expect(contrast(text, ground), `${colour} on ${ground}`).toBeGreaterThanOrEqual(4.5);
      }
    });
  });
});

describe("status category marks", () => {
  // Icons and the column rule are non-text: 3:1 (WCAG 1.4.11) wherever a status icon is drawn, and on a hovered row there.
  const grounds = ["panel", "lane", "canvas", "raised-bg", "overlay-bg"];
  modes.forEach((mode, at) => {
    it.each(categories)(`--cat-%s keeps 3:1 on the panel, the lane and the canvas, plain and hovered, in ${mode} mode`, (category) => {
      const mark = pair(`cat-${category}`)[at] ?? "";
      const [colour, alpha] = wash("hover")[at] ?? ["", 0];
      for (const ground of grounds) {
        const base = pair(ground)[at] ?? "";
        expect(contrast(mark, base), ground).toBeGreaterThanOrEqual(3);
        if (ground === "panel" || ground === "lane") expect(contrast(mark, tint(colour, alpha, base)), `hover on ${ground}`).toBeGreaterThanOrEqual(3);
      }
    });
  });
});

describe("sizes other tokens are built from", () => {
  it.each(["target-lg", "row", "avatar-sm", "avatar-md", "avatar-lg", "avatar-initials", "current-ring", "current-bar"])("--%s is defined", (name) => {
    expect(css).toMatch(new RegExp(`\\n  --${name}: [^;]+;`));
  });
  it("a target is at least 32px with a mouse and 44px for touch, whatever the text size (Fitts's law)", () => {
    expect(css).toContain("--target: max(32px, calc(32 * var(--px)));");
    expect(css).toContain("@media (pointer: coarse) { :root { --target: max(44px, calc(44 * var(--px))); } }");
    expect(css).toContain("--hit: var(--target);");
  });
  it("the larger control is 36px and the option row 32px, and never under the touch target", () => {
    expect(css).toContain("--target-lg: max(calc(36 * var(--px)), var(--target));");
    expect(css).toContain("--row: max(calc(32 * var(--px)), var(--target));");
  });
  it("spacing encodes relation: a label is closer to its control than fields to each other, and fields than groups", () => {
    for (const name of ["gap-label", "gap-field", "gap-group", "gap-section", "gap-inline"]) expect(css).toMatch(new RegExp(`\\n  --${name}: [^;]+;`));
    expect(css).toContain("--gap-label: calc(6 * var(--px));");
    expect(css).toContain("--gap-field: var(--space-4);");
    expect(css).toContain("--gap-group: var(--space-8);");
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

import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const script = readFileSync(new URL("../public/theme.js", import.meta.url), "utf8");

/** What public/theme.js puts on <html> when `stored` is this device's choice. */
function themeOf(stored: string | null | Error) {
  const dataset: { theme?: string } = {};
  runInNewContext(script, {
    localStorage: { getItem: (key: string) => { if (stored instanceof Error) throw stored; return key === "schoty:theme" ? stored : null; } },
    document: { documentElement: { dataset } },
  });
  return dataset.theme;
}

describe("the theme before the first paint (R01-3)", () => {
  it("puts a chosen theme on <html>, and nothing for the system's or an unknown one", () => {
    expect(themeOf("dark")).toBe("dark");
    expect(themeOf("light")).toBe("light");
    expect(themeOf(null)).toBeUndefined();
    expect(themeOf("sepia")).toBeUndefined();
  });
  it("leaves the system's theme where storage is unavailable", () => {
    expect(themeOf(new Error("blocked"))).toBeUndefined();
  });
  it("runs in the head, as a blocking file of its own (the CSP refuses inline scripts)", () => {
    const head = html.slice(0, html.indexOf("</head>"));
    expect(head).toContain('<script src="/theme.js"></script>');
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)/u);
  });
});

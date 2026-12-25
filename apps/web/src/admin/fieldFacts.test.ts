import { describe, expect, it } from "vitest";
import { fieldFacts } from "./fieldFacts.ts";

const option = (name: string, active = true) => ({ id: name, name, active });

describe("fieldFacts: what a field takes, in one line", () => {
  it("names the choices still offered and counts the others", () => {
    expect(fieldFacts({ kind: "single-select", options: [option("Low"), option("High")] })).toBe("Low, High");
    expect(fieldFacts({ kind: "multi-select", options: [option("Web"), option("Fax", false)] })).toBe("Web · 1 not offered");
    expect(fieldFacts({ kind: "single-select", options: [option("Fax", false)] })).toBe("No choice is offered · 1 not offered");
    expect(fieldFacts({ kind: "single-select" })).toBe("No choice is offered");
  });

  it("says bounds and length, and nothing where there is no limit", () => {
    expect(fieldFacts({ kind: "decimal", minimum: "0", maximum: "100" })).toBe("0 to 100");
    expect(fieldFacts({ kind: "integer", minimum: "0" })).toBe("From 0");
    expect(fieldFacts({ kind: "integer", maximum: "9" })).toBe("Up to 9");
    expect(fieldFacts({ kind: "date", minimum: "2026-01-05" })).toMatch(/^From .*2026/u);
    expect(fieldFacts({ kind: "short-text", maxLength: 120 })).toBe("Up to 120 characters");
    expect(fieldFacts({ kind: "boolean" })).toBe("");
  });
});

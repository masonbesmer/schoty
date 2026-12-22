import { describe, expect, it } from "vitest";
import { currencyClash } from "./budgets.ts";

describe("currencyClash (P23-006)", () => {
  const euro = { scope: "project", scopeId: "a", period: "monthly", currency: "EUR", limitMinor: 100 } as const;
  const priced = { currency: "USD", enabled: true, inputPriceMinor: 1, outputPriceMinor: 2 };
  it("names budgets and providers in another currency that can meet the new one", () => {
    expect(currencyClash(euro, [{ scope: "workspace", period: "monthly", currency: "USD", limitMinor: 1 }, { scope: "agent", scopeId: "x", period: "total", currency: "GBP", limitMinor: 1 }],
      [{ ...priced, name: "OpenAI" }, { ...priced, name: "Old", enabled: false }, { ...priced, name: "Local", inputPriceMinor: 0, outputPriceMinor: 0 }]))
      .toEqual(["The workspace budget is in USD.", "An agent's budget is in GBP.", "The provider OpenAI is priced in USD."]);
  });
  it("passes one that never meets them, or has no cost limit", () => {
    const other = { ...euro, scopeId: "b", currency: "USD" };
    expect(currencyClash(euro, [other, { scope: "workspace", period: "total", currency: "USD" }, { scope: "workspace", period: "total", currency: "EUR", limitMinor: 1 }], [])).toEqual([]);
    const { limitMinor, ...tokens } = euro;
    expect(limitMinor).toBe(100);
    expect(currencyClash(tokens, [{ ...other, scopeId: "a" }], [])).toEqual([]);
  });
});

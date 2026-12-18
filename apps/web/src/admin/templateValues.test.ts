import { describe, expect, it } from "vitest";
import { templateFieldValues } from "./templateValues.ts";

const stored = [{ fieldId: "severity", value: { optionIds: ["s1"] } }, { fieldId: "regression", value: { boolean: false } }];

describe("template field values (A04-1)", () => {
  it("sends the stored values back when the form did not touch them", () => {
    expect(templateFieldValues(stored, {}, undefined)).toEqual(stored);
  });

  it("lays edits over the stored values and drops cleared ones", () => {
    expect(templateFieldValues(stored, { severity: null, points: { integer: 3 } }, undefined)).toEqual([
      { fieldId: "regression", value: { boolean: false } }, { fieldId: "points", value: { integer: 3 } },
    ]);
  });

  it("keeps only fields the chosen type uses once they are known", () => {
    expect(templateFieldValues(stored, {}, new Set(["regression"]))).toEqual([{ fieldId: "regression", value: { boolean: false } }]);
  });
});

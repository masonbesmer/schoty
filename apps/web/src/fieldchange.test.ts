import { expect, test } from "vitest";
import { changeSummary } from "./admin/fieldChange.ts";

test("the field-change preview counts in plain grammar (A07-6)", () => {
  expect(changeSummary(1, 0)).toBe("This change doesn’t fit 1 stored issue value.");
  expect(changeSummary(2, 1)).toBe("This change doesn’t fit 2 stored issue values and 1 default.");
  expect(changeSummary(0, 3)).toBe("This change doesn’t fit 3 defaults.");
});

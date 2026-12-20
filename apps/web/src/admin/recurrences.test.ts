import type { components } from "@schoty/sdk";
import { describe, expect, it } from "vitest";
import { describeRule } from "./Recurrences.tsx";

const rule = (byDay: components["schemas"]["Weekday"][]) => ({ frequency: "weekly", interval: 1, byDay, byMonthDay: [], time: "09:00",
  timeZone: "Europe/Berlin", startDate: "2026-12-18" }) as unknown as components["schemas"]["Recurrence"];

describe("describeRule (A08-4)", () => {
  it("names the start date's weekday for a weekly rule with no day", () => {
    expect(describeRule(rule([]))).toBe("Every week on Fri at 09:00 (Europe/Berlin)");
    expect(describeRule(rule(["MO", "TH"]))).toBe("Every week on Mon, Thu at 09:00 (Europe/Berlin)");
  });
});

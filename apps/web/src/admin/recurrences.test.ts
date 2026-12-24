import type { components } from "@schoty/sdk";
import { describe, expect, it } from "vitest";
import { describeRule } from "./schedule.tsx";
import { formatDateTime } from "../time.ts";

const rule = (byDay: components["schemas"]["Weekday"][]) => ({ frequency: "weekly", interval: 1, byDay, byMonthDay: [], time: "09:00",
  timeZone: "Europe/Berlin", startDate: "2026-12-18" }) as unknown as components["schemas"]["Recurrence"];

describe("describeRule (A08-4)", () => {
  it("names the start date's weekday for a weekly rule with no day", () => {
    expect(describeRule(rule([]))).toMatch(/^Every week on Fri at 9:00\sAM \(Europe\/Berlin\)$/u);
    expect(describeRule(rule(["MO", "TH"]))).toMatch(/^Every week on Mon, Thu at 9:00\sAM \(Europe\/Berlin\)$/u);
  });

  it("writes the time of day like the date and time of the next run, and as typed while it is none (R05-30)", () => {
    expect(describeRule({ ...rule(["MO"]), time: "18:05" })).toContain(` at ${formatDateTime("2026-12-14T18:05:00Z", { timeStyle: "short" }, "UTC")} (`);
    expect(describeRule({ ...rule(["MO"]), time: "" })).toBe("Every week on Mon at  (Europe/Berlin)");
  });
});

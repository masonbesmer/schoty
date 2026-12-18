import { describe, expect, it } from "vitest";
import { isDay, shortDate, dateRange } from "./dates.ts";
import { formatDay } from "./time.ts";

describe("shortDate", () => {
  const now = new Date(2026, 11, 7, 12);
  it("drops the year in the current year and keeps the calendar day", () => {
    const value = shortDate("2026-12-31", now);
    expect(value.short).toMatch(/Dec/u);
    expect(value.short).toMatch(/31/u);
    expect(value.short).not.toMatch(/2026/u);
    expect(value.full).toMatch(/2026/u);
    expect(value.full).toMatch(/Thursday/u);
  });
  it("shows the year for other years", () => {
    expect(shortDate("2027-01-01", now).short).toMatch(/2027/u);
  });
  it("reads timestamps in the local time zone and calendar dates in none", () => {
    const zone = process.env.TZ;
    try {
      // West of UTC a calendar date read in local time would fall on the day before.
      process.env.TZ = "America/Los_Angeles";
      expect(shortDate("2026-01-01", now).full).toBe("Thursday, January 1, 2026");
      // 00:30 local on Jan 2 is still Jan 1 in UTC east of it, Jan 2 08:30 UTC here.
      process.env.TZ = "Asia/Tokyo";
      expect(shortDate(new Date(2026, 0, 2, 0, 30).toISOString(), now).full).toBe("Friday, January 2, 2026");
    } finally {
      process.env.TZ = zone;
    }
  });
});

describe("typed dates (A04-1)", () => {
  it("accepts only real dates with a four-digit year", () => {
    expect(isDay("2027-02-03")).toBe(true);
    expect(isDay("20270-02-03")).toBe(false);
    expect(isDay("2027-02-30")).toBe(false);
    expect(isDay("")).toBe(false);
  });
  it("formats a value that is not a date without throwing", () => {
    expect(formatDay("20270-0-01", { month: "long", year: "numeric" })).toBe("20270-0-01");
  });
});

describe("date ranges (A08-3)", () => {
  it("shows the start date the widget sorts by", () => {
    expect(dateRange({ startDate: "2026-11-27", dueDate: "2027-01-11" })).toBe("2026-11-27 → 2027-01-11");
    expect(dateRange({ startDate: "2026-12-17", dueDate: "2026-12-17" })).toBe("2026-12-17");
    expect(dateRange({ startDate: "2026-12-17", dueDate: null })).toBe("starts 2026-12-17");
    expect(dateRange({ dueDate: "2026-12-23" })).toBe("due 2026-12-23");
    expect(dateRange({})).toBeUndefined();
  });
});

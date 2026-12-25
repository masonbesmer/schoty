import { describe, expect, it } from "vitest";
import { agenda, datesText, isDay, outside, shortDate } from "./dates.ts";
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
  it("accepts only years the server takes, so a slip such as 0271 for 2027 is caught (P11-016)", () => {
    for (const day of ["1900-01-01", "1999-12-31", "2000-02-29", "2199-12-31", "2200-12-31"]) expect(isDay(day)).toBe(true);
    for (const day of ["0271-12-25", "0001-01-01", "1899-12-31", "2201-01-01", "9999-12-31"]) expect(isDay(day)).toBe(false);
  });
  it("formats a value that is not a date without throwing", () => {
    expect(formatDay("20270-0-01", { month: "long", year: "numeric" })).toBe("20270-0-01");
  });
});

describe("datesText", () => {
  it("reads as the rows do, and names the only date there is (P09-013)", () => {
    const year = String(new Date().getFullYear());
    expect(datesText({ startDate: `${year}-12-07`, dueDate: `${year}-12-10` })).toBe("Dec 7 → Dec 10");
    expect(datesText({ startDate: `${year}-12-07`, dueDate: `${year}-12-07` })).toBe("Dec 7");
    expect(datesText({ startDate: "2019-12-07" })).toBe("Starts Dec 7, 2019");
    expect(datesText({ dueDate: `${year}-12-29` }, "Target")).toBe("Target Dec 29");
    expect(datesText({})).toBe("No dates");
  });
});

describe("agenda (narrow calendar)", () => {
  const december = { from: "2026-12-01", to: "2026-12-31" };
  const days = (list: ReturnType<typeof agenda<{ key: string; startDate?: string; dueDate?: string }>>) =>
    list.map(({ day, entries }) => `${day}:${entries.map((e) => `${e.item.key}/${e.mark}`).join(",")}`);

  it("lists an issue on its start, its due day and today, not every day between", () => {
    const long = { key: "A", startDate: "2026-12-03", dueDate: "2026-12-28" };
    expect(days(agenda([long], december, "2026-12-20"))).toEqual(["2026-12-03:A/start", "2026-12-20:A/ongoing", "2026-12-28:A/due"]);
  });

  it("carries an issue that began earlier onto the period's first day, and drops one due later", () => {
    const early = { key: "B", startDate: "2026-11-30", dueDate: "2027-01-04" };
    expect(days(agenda([early], december, "2027-01-02"))).toEqual(["2026-12-01:B/ongoing"]);
  });

  it("marks a one-day issue and an issue with only one date", () => {
    const items = [{ key: "C", startDate: "2026-12-05", dueDate: "2026-12-05" }, { key: "D", dueDate: "2026-12-05" }, { key: "E", startDate: "2026-12-06" }];
    expect(days(agenda(items, december, "2026-11-01"))).toEqual(["2026-12-05:C/both,D/due", "2026-12-06:E/start"]);
  });

  it("lists what starts or is due on a day before what continues through it", () => {
    const items = [{ key: "G", startDate: "2026-12-01", dueDate: "2026-12-30" }, { key: "H", dueDate: "2026-12-20" }];
    expect(days(agenda(items, december, "2026-12-20"))).toEqual(["2026-12-01:G/start", "2026-12-20:H/due,G/ongoing", "2026-12-30:G/due"]);
  });

  it("keeps today and milestone days in the period even when empty, and skips the rest", () => {
    expect(days(agenda([], december, "2026-12-20", ["2026-12-24", "2027-01-02"]))).toEqual(["2026-12-20:", "2026-12-24:"]);
    expect(agenda([{ key: "F", dueDate: "2027-02-01" }], december, "2027-01-02")).toEqual([]);
  });
});

describe("outside (the date card's bounds, R03c-9)", () => {
  it("says on which side of the allowed days a day lies", () => {
    expect(outside("2026-12-30", "2026-12-31", "")).toBe("before");
    expect(outside("2027-01-15", "", "2026-12-31")).toBe("after");
    expect(outside("2026-12-31", "2026-12-31", "2026-12-31")).toBeUndefined();
  });
  it("has no bound where none is given, and never refuses an empty date (Clear)", () => {
    expect(outside("2026-12-30")).toBeUndefined();
    expect(outside("2026-12-30", "", "")).toBeUndefined();
    expect(outside("", "2026-12-31", "2027-01-01")).toBeUndefined();
  });
});

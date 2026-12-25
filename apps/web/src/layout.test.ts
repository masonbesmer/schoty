import { afterEach, describe, expect, it, vi } from "vitest";
import { addDays, addMonths, calendarRange, dateAfter, dayList, daysBetween, resize, shift, span, step, timelineRange, weekStart, monthPager } from "./dates.ts";
import { adjust, fits, freeSpot, landing } from "./grid.ts";

describe("dates", () => {
  afterEach(() => { vi.useRealTimers(); });

  it("runs in a time zone with daylight saving time", () => {
    // package.json sets TZ so local-date code meets real DST changes.
    expect(new Date("2026-03-29T12:00:00Z").getTimezoneOffset()).toBe(-120);
    expect(new Date("2026-03-28T12:00:00Z").getTimezoneOffset()).toBe(-60);
  });

  it("finds local dates across DST changes", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-28T23:30:00+01:00"));
    expect(dateAfter(0)).toBe("2026-03-28");
    expect(dateAfter(1)).toBe("2026-03-29");
    expect(dateAfter(2)).toBe("2026-03-30");
    vi.setSystemTime(new Date("2026-03-29T00:30:00+01:00"));
    expect(dateAfter(0)).toBe("2026-03-29");
    expect(dateAfter(1)).toBe("2026-03-30");
    vi.setSystemTime(new Date("2026-10-25T23:30:00+01:00"));
    expect(dateAfter(0)).toBe("2026-10-25");
    expect(dateAfter(-1)).toBe("2026-10-24");
    expect(dateAfter(1)).toBe("2026-10-26");
  });

  it("adds days across months, years and DST changes", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-29", 1)).toBe("2026-03-30");
    expect(addDays("2024-03-01", -1)).toBe("2024-02-29");
    expect(daysBetween("2026-10-24", "2026-10-26")).toBe(2);
    expect(daysBetween("2026-12-10", "2026-12-01")).toBe(-9);
  });

  it("clamps the day of the month", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2024-03-31", -1)).toBe("2024-02-29");
    expect(addMonths("2026-11-15", 2)).toBe("2027-01-15");
    expect(addMonths("2024-02-29", 12)).toBe("2025-02-28");
  });
  it("pages through short months without losing the day meant (P03-022)", () => {
    const page = monthPager();
    expect(page("2027-01-30", 1)).toBe("2027-02-28");
    expect(page("2027-02-28", 1)).toBe("2027-03-30");
    expect(page("2027-03-30", -1)).toBe("2027-02-28");
    expect(page("2027-02-27", 1)).toBe("2027-03-27");
  });

  it("starts weeks on Monday", () => {
    expect(weekStart("2026-12-04")).toBe("2026-11-30");
    expect(weekStart("2026-11-30")).toBe("2026-11-30");
    expect(weekStart("2026-12-06")).toBe("2026-11-30");
    expect(weekStart("2027-01-01")).toBe("2026-12-28");
  });

  it("covers the month with whole weeks", () => {
    expect(calendarRange("month", "2026-12-15")).toEqual({ from: "2026-11-30", to: "2027-01-03" });
    expect(calendarRange("month", "2027-01-15")).toEqual({ from: "2026-12-28", to: "2027-01-31" });
    expect(calendarRange("month", "2026-06-10")).toEqual({ from: "2026-06-01", to: "2026-07-05" });
    expect(calendarRange("week", "2026-12-15")).toEqual({ from: "2026-12-14", to: "2026-12-20" });
    expect(dayList("2026-11-30", "2027-01-03")).toHaveLength(35);
  });

  it("finds the timeline period", () => {
    expect(timelineRange("month", "2024-02-10")).toEqual({ from: "2024-02-01", to: "2024-02-29" });
    expect(step("month", "2026-01-31", 1)).toBe("2026-02-28");
    expect(timelineRange("month", "2026-02-10")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(timelineRange("quarter", "2026-11-10")).toEqual({ from: "2026-10-01", to: "2026-12-31" });
    expect(timelineRange("quarter", "2026-01-01")).toEqual({ from: "2026-01-01", to: "2026-03-31" });
    expect(step("quarter", "2026-11-10", -1)).toBe("2026-08-10");
    expect(step("week", "2026-11-10", 1)).toBe("2026-11-17");
  });

  it("shifts and resizes spans", () => {
    expect(span({ dueDate: "2026-12-04" })).toEqual({ from: "2026-12-04", to: "2026-12-04" });
    expect(span({})).toBeUndefined();
    expect(shift({ startDate: "2026-12-01", dueDate: "2026-12-03" }, 2)).toEqual({ startDate: "2026-12-03", dueDate: "2026-12-05" });
    expect(shift({ dueDate: "2026-12-03" }, -3)).toEqual({ dueDate: "2026-11-30" });
    const item = { startDate: "2026-12-01", dueDate: "2026-12-03" };
    expect(resize(item, "due", 2)).toEqual({ startDate: "2026-12-01", dueDate: "2026-12-05" });
    expect(resize(item, "due", -5)).toEqual({ startDate: "2026-12-01", dueDate: "2026-12-01" });
    expect(resize(item, "start", 5)).toEqual({ startDate: "2026-12-03", dueDate: "2026-12-03" });
    expect(resize({ dueDate: "2026-12-03" }, "due", 2)).toEqual({ startDate: "2026-12-03", dueDate: "2026-12-05" });
    expect(resize({ startDate: "2026-12-03" }, "start", -1)).toEqual({ startDate: "2026-12-02", dueDate: "2026-12-03" });
    expect(resize({}, "due", 2)).toEqual({});
    expect(resize(item, "start", -1)).toEqual({ startDate: "2026-11-30", dueDate: "2026-12-03" });
  });
});

describe("grid", () => {
  const boxes = [{ x: 0, y: 0, w: 6, h: 2 }, { x: 6, y: 0, w: 6, h: 2 }];

  it("rejects overlap and out-of-bounds places", () => {
    expect(fits(boxes, -1, { x: 5, y: 1, w: 2, h: 1 })).toBe(false);
    expect(fits(boxes, -1, { x: 0, y: 2, w: 12, h: 1 })).toBe(true);
    expect(fits(boxes, -1, { x: 11, y: 5, w: 2, h: 1 })).toBe(false);
    expect(fits(boxes, -1, { x: 0, y: 5, w: 1, h: 13 })).toBe(false);
    expect(fits(boxes, 0, { x: 0, y: 0, w: 5, h: 2 })).toBe(true);
  });

  it("places new widgets in the first free spot", () => {
    expect(freeSpot(boxes, 4, 2)).toEqual({ x: 0, y: 2, w: 4, h: 2 });
    expect(freeSpot([{ x: 0, y: 0, w: 4, h: 1 }], 4, 2)).toEqual({ x: 4, y: 0, w: 4, h: 2 });
    expect(freeSpot([], 13, 1)).toBeUndefined();
  });

  it("moves and resizes only into free space", () => {
    expect(adjust(boxes, 0, { y: 1 })).toEqual([{ x: 0, y: 1, w: 6, h: 2 }, boxes[1]]);
    expect(adjust(boxes, 0, { x: 1 })).toBeUndefined();
    expect(adjust(boxes, 0, { w: -1 })?.[0]).toEqual({ x: 0, y: 0, w: 5, h: 2 });
    expect(adjust(boxes, 1, { x: 1 })).toBeUndefined();
    expect(adjust(boxes, 0, { x: -1 })).toBeUndefined();
    expect(adjust(boxes, 0, { h: -2 })).toBeUndefined();
  });

  it("marks where a held widget would land, inside the grid even when it is refused there", () => {
    expect(landing(boxes, 0, { y: 2 })).toEqual({ box: { x: 0, y: 2, w: 6, h: 2 }, free: true });
    expect(landing(boxes, 0, {})).toEqual({ box: boxes[0], free: true });
    expect(landing(boxes, 0, { x: 3 })).toEqual({ box: { x: 3, y: 0, w: 6, h: 2 }, free: false });
    expect(landing(boxes, 1, { x: 4, y: -3 })).toEqual({ box: { x: 6, y: 0, w: 6, h: 2 }, free: false });
    expect(landing(boxes, 0, { w: 20, h: -5 })).toEqual({ box: { x: 0, y: 0, w: 12, h: 1 }, free: false });
    expect(landing(boxes, 5, { x: 1 })).toBeUndefined();
  });
});

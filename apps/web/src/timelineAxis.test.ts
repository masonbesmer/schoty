import { describe, expect, it } from "vitest";
import { timelineRange } from "./dates.ts";
import { axisTicks } from "./timelineAxis.ts";

const texts = (zoom: "week" | "month" | "quarter", day: string, px: number, today = "2020-01-01") => axisTicks(timelineRange(zoom, day), px, today).map((tick) => tick.text);

describe("axisTicks (the timeline's axis, R05-7)", () => {
  it("numbers every day where the numbers fit, each centred in its own day", () => {
    const ticks = axisTicks(timelineRange("month", "2026-12-24"), 27.5, "2026-12-24");
    expect(ticks).toHaveLength(31);
    expect(ticks[1]).toEqual({ day: "2026-12-02", text: "2", left: 27.5, width: 27.5, centred: true, today: false });
    expect(ticks.filter((tick) => tick.today).map((tick) => tick.text)).toEqual(["24"]);
  });
  it("names the month where it changes, and only in a period of several months", () => {
    expect(texts("week", "2026-12-30", 100)).toEqual(["Dec 28", "29", "30", "31", "Jan 1", "2", "3"]);
    expect(texts("week", "2026-12-23", 100)).toEqual(["21", "22", "23", "24", "25", "26", "27"]);
  });
  it("labels a quarter's Mondays, the first of each month with its name", () => {
    expect(texts("quarter", "2026-12-24", 9.25)).toEqual(["Oct 5", "12", "19", "26", "Nov 2", "9", "16", "23", "30", "Dec 7", "14", "21", "28"]);
  });
  it("names the months alone where a week is too narrow for a date", () => {
    expect(texts("quarter", "2026-12-24", 2.6)).toEqual(["Oct", "Nov", "Dec"]);
  });
  it("always labels today, over its own day, in place of a label it would touch", () => {
    const ticks = axisTicks(timelineRange("month", "2026-12-24"), 6.5, "2026-12-24");
    expect(ticks.map((tick) => tick.text)).toEqual(["7", "14", "24", "28"]);
    // A little wider and the 21st clears it.
    expect(texts("month", "2026-12-24", 7.8, "2026-12-24")).toEqual(["7", "14", "21", "24", "28"]);
    const today = ticks.find((tick) => tick.today);
    expect((today?.left ?? 0) + (today?.width ?? 0) / 2).toBeCloseTo(23.5 * 6.5);
  });
  it("gives today the month's name when it takes that label's place", () => {
    expect(texts("quarter", "2026-12-03", 2.6, "2026-12-03")).toEqual(["Oct", "Nov", "Dec 3"]);
  });
  it("keeps today's label inside the axis at either end", () => {
    const px = 2.6;
    const last = axisTicks(timelineRange("quarter", "2026-12-31"), px, "2026-12-31").at(-1);
    expect((last?.left ?? 0) + (last?.width ?? 0)).toBeLessThanOrEqual(92 * px);
    expect(axisTicks(timelineRange("quarter", "2026-10-01"), px, "2026-10-01")[0]?.left).toBe(0);
  });
});

import { describe, expect, it } from "vitest";
import { parseDateTime, parseTime } from "./typedDate.ts";

describe("parseTime", () => {
  it("reads the ways people write a time", () => {
    expect(parseTime("14:30")).toBe("14:30");
    expect(parseTime("9")).toBe("09:00");
    expect(parseTime("9.05")).toBe("09:05");
    expect(parseTime("3pm")).toBe("15:00");
    expect(parseTime("3:30 PM")).toBe("15:30");
    expect(parseTime("12am")).toBe("00:00");
    expect(parseTime("noon")).toBe("12:00");
  });
  it("refuses what is no time", () => {
    expect(parseTime("25:00")).toBeUndefined();
    expect(parseTime("13pm")).toBeUndefined();
    expect(parseTime("soon")).toBeUndefined();
  });
});

describe("parseDateTime", () => {
  const today = "2026-12-29";
  it("reads a date and a time in one field", () => {
    expect(parseDateTime("2027-03-01 14:30", today)).toBe("2027-03-01T14:30");
    expect(parseDateTime("2027-03-01T14:30", today)).toBe("2027-03-01T14:30");
    expect(parseDateTime("tomorrow 9:00", today)).toBe("2026-12-30T09:00");
    expect(parseDateTime("tomorrow at 3 pm", today)).toBe("2026-12-30T15:00");
  });
  it("takes a date alone at midnight", () => {
    expect(parseDateTime("2027-03-01", today)).toBe("2027-03-01T00:00");
  });
  it("gives nothing for what it cannot read", () => {
    expect(parseDateTime("", today)).toBeUndefined();
    expect(parseDateTime("someday 9", today)).toBeUndefined();
  });
});

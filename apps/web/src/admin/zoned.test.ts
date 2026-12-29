import { describe, expect, it } from "vitest";
import { zonedInput } from "./zoned.ts";

describe("zonedInput", () => {
  const today = "2026-12-29";
  it("takes the forms a date-time input holds, and with a space", () => {
    expect(zonedInput("2026-12-31T17:00", today)).toBe("2026-12-31T17:00");
    expect(zonedInput("2026-12-31 17:00", today)).toBe("2026-12-31T17:00");
    expect(zonedInput(" 2026-12-31   9:05 ", today)).toBe("2026-12-31T09:05");
  });
  it("takes a day alone as its midnight, in any form parseDate knows", () => {
    expect(zonedInput("2026-12-31", today)).toBe("2026-12-31T00:00");
    expect(zonedInput("tomorrow", today)).toBe("2026-12-30T00:00");
  });
  it("takes a 12-hour time", () => {
    expect(zonedInput("tomorrow 5:30 pm", today)).toBe("2026-12-30T17:30");
    expect(zonedInput("tomorrow 12:00 am", today)).toBe("2026-12-30T00:00");
  });
  it("refuses what is not a date and time", () => {
    expect(zonedInput("soon", today)).toBeUndefined();
    expect(zonedInput("2026-12-31 25:00", today)).toBeUndefined();
    expect(zonedInput("tomorrow 13:00 pm", today)).toBeUndefined();
  });
});

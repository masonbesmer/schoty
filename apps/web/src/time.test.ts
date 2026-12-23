import { afterEach, describe, expect, it, vi } from "vitest";
import { dateAfter, shortDate } from "./dates.ts";
import {
  currentZone, dayIn, deviceTimeZone, formatDate, formatDateTime, formatDay, formatDayRange, formatDateTimeIn, formatWhen, fromZonedInput, isTimeZone, preferredTimeZone,
  setTimeZonePreference, timeZone, timeZones, toZonedInput, today, zoneAliases, zoneLabel,
} from "./time.ts";

// `pnpm test` runs with TZ=Europe/Berlin: the "device" zone in these tests.
const at = "2026-12-14T01:55:00Z"; // 02:55 in Berlin, 20:55 the day before in New York

afterEach(() => {
  setTimeZonePreference(null);
  vi.useRealTimers();
});

describe("display time zone", () => {
  it("defaults to the device's system zone", () => {
    expect(preferredTimeZone()).toBeNull();
    expect(timeZone()).toBe(deviceTimeZone());
    expect(timeZone()).toBe("Europe/Berlin");
    expect(formatDateTime(at, { hour: "numeric", minute: "2-digit", hourCycle: "h23" })).toBe("02:55");
  });

  it("applies the account's zone to every date-time", () => {
    setTimeZonePreference("America/New_York");
    expect(timeZone()).toBe("America/New_York");
    expect(formatDateTime(at, { hour: "numeric", minute: "2-digit", hourCycle: "h23" })).toBe("20:55");
    expect(formatDate(at, { dateStyle: "full" })).toBe("Sunday, December 13, 2026");
    // Short, without seconds, and never all in numbers (P19-017).
    expect(formatDateTime(at)).toBe(new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short", timeZone: "America/New_York" }));
    expect(formatDate(at)).toBe("Dec 13, 2026");
    setTimeZonePreference("Asia/Kolkata");
    expect(formatDateTime(at, { hour: "numeric", minute: "2-digit", hourCycle: "h23" })).toBe("07:25");
  });

  it("falls back to the device's zone for null or an unknown name", () => {
    setTimeZonePreference("America/New_York");
    setTimeZonePreference(null);
    expect(timeZone()).toBe("Europe/Berlin");
    setTimeZonePreference("Mars/Olympus_Mons");
    expect(preferredTimeZone()).toBeNull();
    expect(isTimeZone("Mars/Olympus_Mons")).toBe(false);
    expect(isTimeZone("")).toBe(false);
    expect(isTimeZone("Pacific/Kiritimati")).toBe(true);
  });

  it("never shifts calendar dates", () => {
    for (const zone of ["Pacific/Pago_Pago", "America/Los_Angeles", "UTC", "Europe/Berlin", "Pacific/Kiritimati"]) {
      setTimeZonePreference(zone);
      expect(formatDay("2026-01-01", { dateStyle: "full" })).toBe("Thursday, January 1, 2026");
      expect(shortDate("2026-01-01", new Date("2026-06-01T12:00:00Z")).full).toBe("Thursday, January 1, 2026");
    }
  });

  it("says a range of days briefly, and as typed when it is not one", () => {
    // ICU puts thin spaces around the dash; plain spaces here keep the expectation readable.
    const plain = (text: string) => text.replace(/\u2009/gu, " ");
    expect(plain(formatDayRange("2026-12-14", "2026-12-20", { day: "numeric", month: "short", year: "numeric" }))).toBe("Dec 14 – 20, 2026");
    expect(plain(formatDayRange("2026-10-01", "2026-12-31", { month: "short", year: "numeric" }))).toBe("Oct – Dec 2026");
    expect(formatDayRange("20270-0-01", "2027-01-31", { month: "short", year: "numeric" })).toBe("20270-0-01 – 2027-01-31");
  });

  it("puts timestamps on the display zone's day", () => {
    setTimeZonePreference("America/New_York");
    expect(shortDate(at, new Date("2026-06-01T12:00:00Z")).full).toBe("Sunday, December 13, 2026");
    setTimeZonePreference(null);
    expect(shortDate(at, new Date("2026-06-01T12:00:00Z")).full).toBe("Monday, December 14, 2026");
  });

  it("has today, and days after it, in the display zone", () => {
    const now = new Date(at);
    expect(today("Europe/Berlin", now)).toBe("2026-12-14");
    expect(today("America/New_York", now)).toBe("2026-12-13");
    expect(dayIn(at, "Pacific/Kiritimati")).toBe("2026-12-14");
    vi.useFakeTimers();
    vi.setSystemTime(now);
    expect(dateAfter(0)).toBe("2026-12-14");
    setTimeZonePreference("America/New_York");
    expect(dateAfter(0)).toBe("2026-12-13");
    expect(dateAfter(1)).toBe("2026-12-14");
  });

  it("converts datetime-local values in the display zone", () => {
    expect(toZonedInput(at, "America/New_York")).toBe("2026-12-13T20:55");
    expect(fromZonedInput("2026-12-13T20:55", "America/New_York")).toBe("2026-12-14T01:55:00.000Z");
    setTimeZonePreference("Asia/Tokyo");
    expect(toZonedInput(at)).toBe("2026-12-14T10:55");
    expect(fromZonedInput("2026-12-14T10:55")).toBe("2026-12-14T01:55:00.000Z");
    // Summer time: Berlin is UTC+2 in July.
    expect(fromZonedInput("2026-07-01T12:00", "Europe/Berlin")).toBe("2026-07-01T10:00:00.000Z");
    // 02:30 does not exist in Berlin on 2026-03-29; it moves forward to 03:30 CEST.
    expect(fromZonedInput("2026-03-29T02:30", "Europe/Berlin")).toBe("2026-03-29T01:30:00.000Z");
    // West of UTC too (A02-2): 02:30 does not exist in New York on 2027-03-14; 03:30 EDT is 07:30Z.
    expect(fromZonedInput("2027-03-14T02:30", "America/New_York")).toBe("2027-03-14T07:30:00.000Z");
    expect(fromZonedInput("2027-03-14T02:30", "America/Los_Angeles")).toBe("2027-03-14T10:30:00.000Z");
    // East of UTC, southern hemisphere: Sydney skips 02:00-03:00 on 2026-10-04 (AEST +10 to AEDT +11).
    expect(fromZonedInput("2026-10-04T02:30", "Australia/Sydney")).toBe("2026-10-03T16:30:00.000Z");
    // Times either side of the gap are unchanged.
    expect(fromZonedInput("2027-03-14T01:59", "America/New_York")).toBe("2027-03-14T06:59:00.000Z");
    expect(fromZonedInput("2027-03-14T03:00", "America/New_York")).toBe("2027-03-14T07:00:00.000Z");
    // 01:30 happens twice in New York on 2026-11-01; the first (EDT) is taken.
    expect(fromZonedInput("2026-11-01T01:30", "America/New_York")).toBe("2026-11-01T05:30:00.000Z");
    expect(fromZonedInput("2026-10-25T02:30", "Europe/Berlin")).toBe("2026-10-25T00:30:00.000Z");
    expect(fromZonedInput("", "UTC")).toBeUndefined();
    expect(fromZonedInput("yesterday", "UTC")).toBeUndefined();
  });

  it("lists IANA zones with their offsets", () => {
    const zones = timeZones();
    expect(zones).toContain("UTC");
    expect(zones).toContain("America/New_York");
    expect(zones).toContain(deviceTimeZone());
    expect(zoneLabel("America/New_York", new Date(at))).toBe("America/New York (GMT-5)");
    // Current names, not the old ones browsers still list (A02-3); the old name stays searchable.
    expect(zones).toContain("Asia/Kolkata");
    expect(zones).toContain("Europe/Kyiv");
    expect(zones).not.toContain("Asia/Calcutta");
    expect(currentZone("Asia/Saigon")).toBe("Asia/Ho_Chi_Minh");
    expect(currentZone("Europe/Berlin")).toBe("Europe/Berlin");
    expect(zoneAliases("Asia/Kolkata")).toEqual(["Asia/Calcutta", "IST", "India"]);
  });
});

describe("formatDateTimeIn", () => {
  it("names the rule's zone and adds the display zone when it reads differently (A08-5)", () => {
    const at = "2026-12-16T07:00:00Z";
    expect(formatDateTimeIn(at, "Europe/Berlin", "America/Chicago").replace(/\u202F/gu, " ")).toBe("Dec 16, 2026, 8:00 AM Europe/Berlin (Dec 16, 2026, 1:00 AM America/Chicago)");
    for (const same of ["Europe/Berlin", "Europe/Paris"]) expect(formatDateTimeIn(at, "Europe/Berlin", same)).toBe(`${formatDateTime(at, undefined, "Europe/Berlin")} Europe/Berlin`);
  });
});

describe("formatWhen", () => {
  it("shows the time today, the day before that, and the year only when it differs (ADR 0167)", () => {
    const now = new Date("2026-12-14T12:00:00Z");
    expect(formatWhen(at, "Europe/Berlin", now)).toBe(formatDateTime(at, { timeStyle: "short" }, "Europe/Berlin"));
    expect(formatWhen(at, "America/New_York", now)).toBe(formatDay("2026-12-13", { month: "short", day: "numeric" }));
    expect(formatWhen("2025-12-31T12:00:00Z", "Europe/Berlin", now)).toBe(formatDay("2025-12-31", { month: "short", day: "numeric", year: "numeric" }));
  });
});

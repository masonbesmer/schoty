import { describe, expect, it } from "vitest";
import { compactCode, digitsOnly, normaliseEmail, normaliseIssueKey, parseDate, parseNumber, parseTime, tidyText } from "./forgiving.ts";

// Tuesday, 29 December 2026.
const today = "2026-12-29";

describe("parseDate (Postel's law)", () => {
  it.each([
    ["2026-12-31", "2026-12-31"], ["2026/12/31", "2026-12-31"], ["20261231", "2026-12-31"], [" 2027-1-5 ", "2027-01-05"],
    ["today", today], ["Today", today], ["tod", today], ["now", today], ["tomorrow", "2026-12-30"], ["tmr", "2026-12-30"], ["yesterday", "2026-12-28"],
  ])("reads %s", (text, wanted) => { expect(parseDate(text, today)).toBe(wanted); });

  it.each([
    ["fri", "2027-01-01"], ["Friday", "2027-01-01"], ["tue", today], ["mon", "2027-01-04"], ["thurs", "2026-12-31"], ["this fri", "2027-01-01"],
    ["next fri", "2027-01-08"], ["next monday", "2027-01-04"],
  ])("reads the weekday %s as the next one, today included", (text, wanted) => { expect(parseDate(text, today)).toBe(wanted); });

  it.each([
    ["next week", "2027-01-04"], ["next month", "2027-01-01"], ["eow", "2027-01-01"], ["end of week", "2027-01-01"], ["eom", "2026-12-31"], ["end of month", "2026-12-31"],
  ])("reads %s", (text, wanted) => { expect(parseDate(text, today)).toBe(wanted); });

  it.each([
    ["+3d", "2027-01-01"], ["3d", "2027-01-01"], ["3 days", "2027-01-01"], ["in 2 weeks", "2027-01-12"], ["+1w", "2027-01-05"], ["a week", "2027-01-05"],
    ["1m", "2027-01-29"], ["in 1 month", "2027-01-29"], ["2 days ago", "2026-12-27"], ["-1w", "2026-12-22"], ["−2d", "2026-12-27"], ["1y", "2027-12-29"],
  ])("reads the relative amount %s", (text, wanted) => { expect(parseDate(text, today)).toBe(wanted); });

  it.each([
    ["12/31", "2026-12-31"], ["1/5", "2027-01-05"], ["12/31/26", "2026-12-31"], ["12/31/2026", "2026-12-31"], ["31/12/2026", "2026-12-31"],
    ["31.12.2026", "2026-12-31"], ["31.12.", "2026-12-31"], ["31.12", "2026-12-31"], ["5.1.", "2027-01-05"], ["31-12-26", "2026-12-31"], ["12-31", "2026-12-31"],
  ])("reads the numeric date %s", (text, wanted) => { expect(parseDate(text, today)).toBe(wanted); });

  it.each([
    ["Dec 31", "2026-12-31"], ["dec. 31", "2026-12-31"], ["31 December 2026", "2026-12-31"], ["December 31, 2026", "2026-12-31"], ["jan 5th", "2027-01-05"],
    ["5th of jan", "2027-01-05"], ["sept 3 2027", "2027-09-03"], ["3 Mar 27", "2027-03-03"],
  ])("reads the named month in %s", (text, wanted) => { expect(parseDate(text, today)).toBe(wanted); });

  it.each(["", "  ", "banana", "2/30", "13/13", "31.13.2026", "2026-02-30", "may", "next year", "dec 2026", "99999999"])("refuses %j rather than guessing", (text) => {
    expect(parseDate(text, today)).toBeUndefined();
  });
});

describe("parseNumber", () => {
  it.each([
    ["42", 42], [" 42 ", 42], ["+7", 7], ["-3", -3], ["−3", -3], ["1,234", 1234], ["1,234,567", 1234567], ["1,234.5", 1234.5], ["1.234,5", 1234.5],
    ["3,5", 3.5], ["0.25", .25], [".5", .5], ["1 234", 1234], ["1'234", 1234], ["1_000", 1000], ["1.234.567", 1234567],
  ])("reads %s", (text, wanted) => { expect(parseNumber(text)).toBe(wanted); });
  it.each(["", "abc", "1e5", "1,2,3", "--1", "1.2.3"])("refuses %j", (text) => { expect(parseNumber(text)).toBeUndefined(); });
});

describe("normaliseEmail", () => {
  it.each([
    ["ann@example.org", "ann@example.org"], ["  Ann@Example.ORG ", "Ann@example.org"], ["mailto:ann@x.org", "ann@x.org"], ["<ann@x.org>", "ann@x.org"],
    ["Ann Lee <ann@X.org>", "ann@x.org"], ["ann @ x.org", "ann@x.org"], ["ann@x.org.", "ann@x.org"], ["\"ann@x.org\"", "ann@x.org"], ["", ""],
  ])("sends %j as %j", (text, wanted) => { expect(normaliseEmail(text)).toBe(wanted); });
});

describe("codes and keys", () => {
  it("drops spaces, dashes and dots from a pasted code", () => {
    expect(compactCode(" 123 456 ")).toBe("123456");
    expect(compactCode("123-456")).toBe("123456");
    expect(compactCode("abcd efgh")).toBe("abcdefgh");
    expect(digitsOnly("12 34-56")).toBe("123456");
  });
  it.each([
    ["ATL-12", "ATL-12"], ["atl-12", "ATL-12"], ["Atl 12", "ATL-12"], ["atl12", "ATL-12"], ["#ATL-12", "ATL-12"], ["A1B-7", "A1B-7"], ["atl-012", "ATL-12"],
    ["https://schoty.example/?workspace=x&issue=atl-9", "ATL-9"],
  ])("reads the issue key %s", (text, wanted) => { expect(normaliseIssueKey(text)).toBe(wanted); });
  it.each(["", "12", "ATL-", "not a key", "ATL-12-3"])("finds no key in %j", (text) => { expect(normaliseIssueKey(text)).toBeUndefined(); });
  it("tidies names", () => {
    expect(tidyText("  two \n  words\t")).toBe("two words");
  });
  it.each([
    ["9", "09:00"], ["21", "21:00"], ["9:00", "09:00"], ["09:05", "09:05"], ["9am", "09:00"], ["9 AM", "09:00"], ["9pm", "21:00"],
    ["9:30 p.m.", "21:30"], ["12am", "00:00"], ["12pm", "12:00"], ["0900", "09:00"], ["930", "09:30"], ["2130", "21:30"],
    ["21.30", "21:30"], ["21h30", "21:30"], ["09:00:00", "09:00"], [" noon ", "12:00"], ["Midnight", "00:00"], ["0", "00:00"],
  ])("reads the time %j", (text, wanted) => { expect(parseTime(text)).toBe(wanted); });
  it.each(["", "24", "25:00", "9:60", "13pm", "0am", "abc", "9:5", "12345", "9 o'clock"])("finds no time in %j", (text) => { expect(parseTime(text)).toBeUndefined(); });
});

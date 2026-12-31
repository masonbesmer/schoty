/**
 * Forgiving input (Laws of UX: Postel's law, Tesler's law). Liberal in what is accepted, strict in what is sent: every function
 * here takes what a person types or pastes and returns the one strict form the app sends, or `undefined` when it cannot be
 * understood (the caller then says, in words, what it expects; it never clears what was typed).
 *
 *   parseDate("next fri", today)    → "2027-01-08"      dates in many formats and natural words
 *   parseNumber("1,234.5")          → 1234.5            numbers with separators, either decimal mark
 *   parseTime("9pm")                → "21:00"           times of day: "9", "9:00", "9am", "0900", "21.30", "noon"
 *   normaliseEmail(" Ann <A@X.ORG>") → "A@x.org"         trimmed, unwrapped, domain in lower case
 *   compactCode("123 456")          → "123456"          pasted codes and tokens with spaces or dashes
 *   normaliseIssueKey("atl 12")     → "ATL-12"          issue keys in any case, with a space, a # or in a link
 *   tidyText("  two   words ")      → "two words"       names and titles
 *
 * Pure functions: no DOM, no time zone (the caller passes today's date as YYYY-MM-DD, `dateAfter(0)` in dates.ts).
 */
import { addDays, addMonths, isDay, weekStart } from "../dates.ts";

const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/** A weekday or month name, or a prefix of at least three letters of one ("fri", "thurs", "sept"): its index, else -1. */
const nameIndex = (names: readonly string[], word: string) => word.length >= 3 ? names.findIndex((name) => name.startsWith(word)) : -1;

const pad = (n: number) => String(n).padStart(2, "0");
const day = (year: number, month: number, date: number) => {
  const text = `${String(year).padStart(4, "0")}-${pad(month)}-${pad(date)}`;
  return isDay(text) ? text : undefined;
};
/** A two-digit year is this century's. */
const fullYear = (text: string) => text.length <= 2 ? 2000 + Number(text) : Number(text);
/** A month and day without a year: the next time it comes, today included (a due date is usually ahead). */
const upcoming = (today: string, month: number, date: number) => {
  const year = Number(today.slice(0, 4));
  const found = day(year, month, date);
  if (found && found >= today) return found;
  return day(year + 1, month, date) ?? found;
};

const UNITS: Record<string, "d" | "w" | "m" | "y"> = {
  d: "d", day: "d", days: "d", w: "w", wk: "w", wks: "w", week: "w", weeks: "w",
  m: "m", mo: "m", mos: "m", month: "m", months: "m", y: "y", yr: "y", yrs: "y", year: "y", years: "y",
};
const move = (from: string, amount: number, unit: "d" | "w" | "m" | "y") =>
  unit === "d" ? addDays(from, amount) : unit === "w" ? addDays(from, amount * 7) : addMonths(from, unit === "m" ? amount : amount * 12);

/**
 * A calendar date (YYYY-MM-DD) from what a person typed, relative to `today` (YYYY-MM-DD), or undefined.
 * Understood: ISO and compact ISO ("2026-12-31", "2026/12/31", "20261231"); "today", "tomorrow", "yesterday" and short forms;
 * weekdays ("fri", "friday": the next one, today included; "next fri": the one in next week); "next week" (its Monday),
 * "next month" (its first day), "end of week"/"eow" (Friday), "end of month"/"eom"; relative amounts ("+3d", "3 days",
 * "in 2 weeks", "-1w", "2 months ago"); numeric dates with "/" (month first unless the first number cannot be a month:
 * "12/31", "31/12/2026"), with "." or "-" (day first: "31.12.2026", "31.12.", "31-12-26"); month names ("Dec 31",
 * "31 December 2026", "jan 5th"). A date without a year is the next one to come. Out-of-range days are refused, not rolled over.
 */
export function parseDate(input: string, today: string): string | undefined {
  const text = input.trim().toLowerCase().replace(/\s+/gu, " ").replace(/,/gu, " ").replace(/\s+/gu, " ").trim();
  if (!text || !isDay(today)) return undefined;
  if (isDay(text)) return text;
  const words: Record<string, number> = { today: 0, tod: 0, now: 0, tdy: 0, tomorrow: 1, tmr: 1, tmrw: 1, tom: 1, tomorow: 1, yesterday: -1, yday: -1 };
  const said = words[text];
  if (said !== undefined) return addDays(today, said);
  let match: RegExpExecArray | null;
  // ISO with other separators, or compact.
  if ((match = /^(\d{4})[/.\- ](\d{1,2})[/.\- ](\d{1,2})$/u.exec(text) ?? /^(\d{4})(\d{2})(\d{2})$/u.exec(text))) {
    return day(Number(match[1]), Number(match[2]), Number(match[3]));
  }
  if (text === "next week") return addDays(weekStart(today), 7);
  if (text === "next month") return addMonths(`${today.slice(0, 8)}01`, 1);
  if (text === "end of week" || text === "eow") return addDays(weekStart(today), 4);
  if (text === "end of month" || text === "eom") return addDays(addMonths(`${today.slice(0, 8)}01`, 1), -1);
  // Weekdays: "fri", "friday", "this fri", "next friday", "on fri".
  if ((match = /^(?:(this|next|on) )?([a-z]+)$/u.exec(text))) {
    const index = nameIndex(WEEKDAYS, match[2] ?? "");
    if (index >= 0) {
      if (match[1] === "next") return addDays(weekStart(today), 7 + index);
      const offset = (index - ((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7) + 7) % 7;
      return addDays(today, offset);
    }
  }
  // Relative amounts: "+3d", "3d", "-1 w", "in 2 weeks", "3 days", "2 months ago", "a week".
  if ((match = /^(in )?([+\-−]?)\s?(\d+|an?) ?([a-z]+)( ago| from now)?$/u.exec(text))) {
    const unit = UNITS[match[4] ?? ""];
    if (unit) {
      const amount = match[3] === "a" || match[3] === "an" ? 1 : Number(match[3]);
      const back = match[2] === "-" || match[2] === "−" || match[5] === " ago";
      return move(today, back ? -amount : amount, unit);
    }
  }
  // Numeric dates with a slash: month first, unless the first number is no month (then day first).
  if ((match = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?$/u.exec(text))) {
    let [first, second] = [Number(match[1]), Number(match[2])];
    if (first > 12 && second <= 12) [first, second] = [second, first];
    return match[3] ? day(fullYear(match[3]), first, second) : upcoming(today, first, second);
  }
  // Day first with a dot or a dash: "31.12.2026", "31.12.", "31.12", "31-12-26".
  if ((match = /^(\d{1,2})[.-](\d{1,2})(?:[.-](\d{2}|\d{4})?)?$/u.exec(text))) {
    let [date, month] = [Number(match[1]), Number(match[2])];
    if (month > 12 && date <= 12) [date, month] = [month, date];
    return match[3] ? day(fullYear(match[3]), month, date) : upcoming(today, month, date);
  }
  // Month names: "dec 31", "december 31 2026", "31 dec", "31 december 2026", "jan 5th", "5th of jan".
  const tokens = text.replace(/(\d+)(st|nd|rd|th)\b/gu, "$1").replace(/\bof\b/gu, " ").split(" ").filter(Boolean);
  const monthAt = tokens.findIndex((token) => /^[a-z]+\.?$/u.test(token) && nameIndex(MONTHS, token.replace(".", "")) >= 0);
  if (monthAt >= 0 && tokens.length >= 2 && tokens.length <= 3) {
    const month = nameIndex(MONTHS, (tokens[monthAt] ?? "").replace(".", "")) + 1;
    const numbers = tokens.filter((_, at) => at !== monthAt);
    if (numbers.every((token) => /^\d+$/u.test(token))) {
      const [a, b] = numbers;
      if (a === undefined || a.length > 2) return undefined;
      return b === undefined ? upcoming(today, month, Number(a)) : day(fullYear(b), month, Number(a));
    }
  }
  return undefined;
}

/**
 * A number from what was typed, or undefined: spaces, apostrophes and underscores between digits are dropped ("1 234",
 * "1'234"); with both "," and "." the last one is the decimal mark ("1,234.5", "1.234,5"); a lone "," is a thousands
 * separator before exactly three digits ("1,234") and a decimal mark otherwise ("3,5"). A leading "+" and the minus sign
 * "−" are understood.
 */
export function parseNumber(input: string): number | undefined {
  let text = input.trim().replace(/[\s'_]/gu, "").replace(/^\+/u, "").replace(/^[−–]/u, "-");
  if (!text) return undefined;
  const comma = text.lastIndexOf(","), dot = text.lastIndexOf(".");
  if (comma >= 0 && dot >= 0) {
    const decimal = comma > dot ? "," : ".";
    const thousands = decimal === "," ? "." : ",";
    text = text.replaceAll(thousands, "").replace(decimal, ".");
  } else if (comma >= 0) {
    text = /^-?\d{1,3}(,\d{3})+$/u.test(text) ? text.replaceAll(",", "") : text.replace(",", ".");
  } else if ((text.match(/\./gu) ?? []).length > 1) {
    text = /^-?\d{1,3}(\.\d{3})+$/u.test(text) ? text.replaceAll(".", "") : text;
  }
  if (!/^-?(\d+\.?\d*|\.\d+)$/u.test(text)) return undefined;
  const value = Number(text);
  return Number.isFinite(value) ? value : undefined;
}

/**
 * A time of day as HH:MM (24-hour), from what people type: "9" and "21" (whole hours), "9:00", "9.30", "21h30", "0900" and
 * "930" (hours and minutes run together), "9am", "9:30 p.m.", "12am" (midnight), "noon" and "midnight". Seconds ("09:00:00")
 * are dropped. Undefined for anything else, also an hour past 23 or minutes past 59.
 */
export function parseTime(input: string): string | undefined {
  const text = input.trim().toLowerCase().replace(/\s+/gu, " ");
  if (text === "noon" || text === "midday") return "12:00";
  if (text === "midnight") return "00:00";
  const match = /^(\d{1,2})(?:[:.h ]?(\d{2}))?(?::\d{2})? ?(?:(a|p)\.?m?\.?)?$/u.exec(text) ?? /^(\d{1,2})(\d{2})$/u.exec(text);
  if (!match?.[1]) return undefined;
  let hour = Number(match[1]);
  const minute = Number(match[2] ?? 0);
  const half = match[3];
  if (half) {
    if (hour < 1 || hour > 12) return undefined;
    hour = (hour % 12) + (half === "p" ? 12 : 0);
  }
  return hour > 23 || minute > 59 ? undefined : `${pad(hour)}:${pad(minute)}`;
}

/**
 * An email address as it is sent: trimmed, without "mailto:", angle brackets, quotes or a display name ("Ann <ann@x.org>"),
 * white space inside dropped, and the domain in lower case (the part before @ is left as typed). "" stays "".
 */
export function normaliseEmail(input: string): string {
  let text = input.trim();
  const wrapped = /<([^<>]+)>\s*$/u.exec(text);
  if (wrapped?.[1]) text = wrapped[1];
  text = text.replace(/^mailto:/iu, "").replace(/^["'<]+|["'>.,;]+$/gu, "").replace(/\s+/gu, "");
  const at = text.lastIndexOf("@");
  return at > 0 ? `${text.slice(0, at)}@${text.slice(at + 1).toLowerCase()}` : text;
}

/** A pasted code or token as sent: white space, dashes and dots between its characters dropped ("123 456", "123-456"). */
export const compactCode = (input: string) => input.replace(/[\s\-–—.]/gu, "");

/** Only the digits of what was typed or pasted (a one-time code with any separators). */
export const digitsOnly = (input: string) => input.replace(/\D/gu, "");

/**
 * An issue key in its one form ("ATL-12"), from any case, a space or no separator between project and number, a leading
 * "#", or a link that names it (`?issue=ATL-12`). Undefined when there is none.
 */
export function normaliseIssueKey(input: string): string | undefined {
  let text = input.trim();
  const linked = /[?&]issue=([^&#\s]+)/u.exec(text);
  if (linked?.[1]) text = decodeURIComponent(linked[1]);
  const match = /^#?([a-z][a-z0-9]{0,9}?)[\s\-_]?(\d{1,9})$/iu.exec(text);
  return match?.[1] && match[2] ? `${match[1].toUpperCase()}-${String(Number(match[2]))}` : undefined;
}

/** A name or title as sent: trimmed, runs of white space (also line breaks and tabs) as one space. */
export const tidyText = (input: string) => input.replace(/\s+/gu, " ").trim();

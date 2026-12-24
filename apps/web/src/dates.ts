import { formatDate, formatDay, timeZone, today } from "./time.ts";

/** Calendar dates (YYYY-MM-DD) have no time zone; the math runs in UTC so it never crosses a DST change. */
const DAY = 86_400_000;
const toDate = (day: string) => new Date(`${day}T00:00:00Z`);
const iso = (date: Date) => date.toISOString().slice(0, 10);

/** Date `days` after today, in the display time zone (ADR 0095), as YYYY-MM-DD. */
export function dateAfter(days: number): string {
  return addDays(today(), days);
}

/**
 * True for a calendar date the app can show and send: YYYY-MM-DD that exists, in a year from 1900 to 2200 as the server
 * takes them. A date field hands over whatever is typed, e.g. "20270-02-03" for a five-digit year (A04-1), or, from
 * Chrome, "0271-12-25" for a slip like 12/25/20271 (P11-016); such a value is never parsed further.
 */
export const isDay = (value: string) => /^(?:19|20|21)\d{2}-\d{2}-\d{2}$|^2200-\d{2}-\d{2}$/u.test(value) && !Number.isNaN(toDate(value).getTime()) && iso(toDate(value)) === value;

/**
 * Where a day lies when it is outside the days allowed, `min` to `max` (either may be "" or undefined for no bound):
 * "before" the first, "after" the last, else undefined. An empty `day` is never outside.
 */
export const outside = (day: string, min?: string, max?: string): "before" | "after" | undefined =>
  !day ? undefined : min && day < min ? "before" : max && day > max ? "after" : undefined;

/** What to say when a typed date is not one. */
export const notADay = "Type a date with a year from 1900 to 2200, or pick one.";

export const addDays = (day: string, days: number) => iso(new Date(toDate(day).getTime() + days * DAY));
export const daysBetween = (from: string, to: string) => Math.round((toDate(to).getTime() - toDate(from).getTime()) / DAY);

/** Same day of the month `months` later, clamped to the month's last day. */
export function addMonths(day: string, months: number): string {
  const date = toDate(day);
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(date.getUTCDate(), last));
  return iso(target);
}

/**
 * Page Up and Page Down through a date grid. A shorter month clamps the day only while passing it: January 30, February 28,
 * March 30 (P03-022). The day meant is kept until the grid is left on another day.
 */
export function monthPager(): (day: string, months: number) => string {
  let at = "";
  let meant = 0;
  return (day, months) => {
    if (day !== at) meant = Number(day.slice(8));
    const month = addMonths(monthStart(day), months);
    const last = Number(monthEnd(month).slice(8));
    at = addDays(month, Math.min(meant, last) - 1);
    return at;
  };
}

/** Weeks start on Monday. */
export const weekStart = (day: string) => addDays(day, -((toDate(day).getUTCDay() + 6) % 7));
const monthStart = (day: string) => `${day.slice(0, 8)}01`;
const monthEnd = (day: string) => addDays(addMonths(monthStart(day), 1), -1);

export function dayList(from: string, to: string): string[] {
  return Array.from({ length: daysBetween(from, to) + 1 }, (_, at) => addDays(from, at));
}

export type CalendarMode = "month" | "week";
export type Zoom = "week" | "month" | "quarter";
export type Range = { from: string; to: string };

/** Whole weeks covering the month, or the week, that contains `day`. */
export function calendarRange(mode: CalendarMode, day: string): Range {
  if (mode === "week") return { from: weekStart(day), to: addDays(weekStart(day), 6) };
  return { from: weekStart(monthStart(day)), to: addDays(weekStart(monthEnd(day)), 6) };
}

/** The week, month or quarter that contains `day`. */
export function timelineRange(zoom: Zoom, day: string): Range {
  if (zoom === "week") return calendarRange("week", day);
  if (zoom === "month") return { from: monthStart(day), to: monthEnd(day) };
  const quarter = `${day.slice(0, 5)}${String(Math.floor((Number(day.slice(5, 7)) - 1) / 3) * 3 + 1).padStart(2, "0")}-01`;
  return { from: quarter, to: addDays(addMonths(quarter, 3), -1) };
}

/** Moves a calendar or timeline anchor one period back (-1) or forward (1). */
export function step(period: CalendarMode | Zoom, day: string, by: number): string {
  if (period === "week") return addDays(day, 7 * by);
  return addMonths(day, (period === "quarter" ? 3 : 1) * by);
}

export type Dated = { startDate?: string | undefined; dueDate?: string | undefined };
export type Dates = { startDate?: string; dueDate?: string };

/** First and last day an issue occupies, or nothing when it has no dates. */
export function span(item: Dated): Range | undefined {
  const from = item.startDate ?? item.dueDate;
  const to = item.dueDate ?? item.startDate;
  return from && to ? { from, to } : undefined;
}

/** The dates of an issue or milestone as text: "Dec 7 → Dec 10", "Dec 7" for one day, or the one date set, named (`due`: what the end is called). */
export function datesText({ startDate, dueDate }: Dated, due = "Due"): string {
  const day = (value: string) => shortDate(value).short;
  if (startDate && dueDate) return startDate === dueDate ? day(dueDate) : `${day(startDate)} → ${day(dueDate)}`;
  return startDate ? `Starts ${day(startDate)}` : dueDate ? `${due} ${day(dueDate)}` : "No dates";
}

/** Moves every date the issue has by `days`, keeping its length. */
export function shift(item: Dated, days: number): Dates {
  return { ...(item.startDate && { startDate: addDays(item.startDate, days) }), ...(item.dueDate && { dueDate: addDays(item.dueDate, days) }) };
}

/** Moves one end of an issue's span by `days`, never past the other end. */
export function resize(item: Dated, edge: "start" | "due", days: number): Dates {
  const range = span(item);
  if (!range) return {};
  if (edge === "start") {
    const start = addDays(range.from, days);
    return { startDate: daysBetween(start, range.to) < 0 ? range.to : start, dueDate: range.to };
  }
  const due = addDays(range.to, days);
  return { startDate: range.from, dueDate: daysBetween(range.from, due) < 0 ? range.from : due };
}

/**
 * A date as "Dec 7" in the current year and "Dec 7, 2027" otherwise, with the full date for a tooltip.
 * A calendar date (YYYY-MM-DD) is shown as is, in UTC; a timestamp in the display time zone (ADR 0095).
 */
export function shortDate(value: string, now = new Date(), zone = timeZone()): { short: string; full: string } {
  const day = value.length === 10;
  const year = (day ? value : today(zone, new Date(value))).slice(0, 4);
  const short: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", ...(year !== today(zone, now).slice(0, 4) && { year: "numeric" }) };
  return day
    ? { short: formatDay(value, short), full: formatDay(value, { dateStyle: "full" }) }
    : { short: formatDate(value, short, zone), full: formatDate(value, { dateStyle: "full" }, zone) };
}

/** Why an issue is listed on an agenda day: it starts, is due, both, or is under way (carried in from earlier, or today). */
export type AgendaMark = "start" | "due" | "both" | "ongoing";
export type AgendaDay<T> = { day: string; entries: { item: T; mark: AgendaMark }[] };

/**
 * The calendar as a list of days, for a screen too narrow for a month grid. Listing a long issue on every day it covers
 * would repeat it dozens of times, so an issue is listed on its first day in the period (its start, or the period's first
 * day when it began earlier), on its due day, and on today when today falls inside it. Days with nothing listed are left
 * out, except today and the `extra` days (a milestone's) inside the period. Calendar dates only: no time zone moves them.
 */
export function agenda<T extends Dated>(items: readonly T[], period: Range, today: string, extra: readonly string[] = []): AgendaDay<T>[] {
  const inPeriod = (day: string) => day >= period.from && day <= period.to;
  const byDay = new Map<string, AgendaDay<T>["entries"]>();
  for (const day of [today, ...extra]) if (inPeriod(day)) byDay.set(day, []);
  for (const item of items) {
    const occupied = span(item);
    if (!occupied || occupied.to < period.from || occupied.from > period.to) continue;
    const days = new Set([occupied.from < period.from ? period.from : occupied.from]);
    if (inPeriod(occupied.to)) days.add(occupied.to);
    if (inPeriod(today) && today >= occupied.from && today <= occupied.to) days.add(today);
    for (const day of days) {
      const starts = item.startDate === day;
      const due = item.dueDate === day;
      const mark: AgendaMark = starts && due ? "both" : starts ? "start" : due ? "due" : "ongoing";
      byDay.set(day, [...byDay.get(day) ?? [], { item, mark }]);
    }
  }
  // Within a day, what starts or is due there comes before what merely continues (a stable sort keeps the server's order).
  const ongoingLast = (entries: AgendaDay<T>["entries"]) => [...entries].sort((a, b) => Number(a.mark === "ongoing") - Number(b.mark === "ongoing"));
  return [...byDay].sort(([a], [b]) => a.localeCompare(b)).map(([day, entries]) => ({ day, entries: ongoingLast(entries) }));
}

/** Calendar dates (YYYY-MM-DD) have no time zone; the math runs in UTC so it never crosses a DST change. */
const DAY = 86_400_000;
const toDate = (day: string) => new Date(`${day}T00:00:00Z`);
const iso = (date: Date) => date.toISOString().slice(0, 10);

/** Date `days` after today, in the browser's time zone, as YYYY-MM-DD. */
export function dateAfter(days: number): string {
  const day = new Date();
  day.setDate(day.getDate() + days);
  return `${String(day.getFullYear())}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
}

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
 * A calendar date (YYYY-MM-DD) is shown as is, in UTC; a timestamp in the browser's time zone.
 */
export function shortDate(value: string, now = new Date()): { short: string; full: string } {
  const day = value.length === 10;
  const date = day ? toDate(value) : new Date(value);
  const zone = day ? { timeZone: "UTC" } : {};
  const year = day ? date.getUTCFullYear() : date.getFullYear();
  return {
    short: date.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(year !== now.getFullYear() && { year: "numeric" }), ...zone }),
    full: date.toLocaleDateString(undefined, { dateStyle: "full", ...zone }),
  };
}

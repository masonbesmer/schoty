import type { components } from "@schoty/sdk";
import { useId, useMemo, type ComponentProps } from "react";
import { formatDateTime, isTimeZone, timeZones } from "../time.ts";

type Weekday = components["schemas"]["Weekday"];
export const days: [Weekday, string][] = [["MO", "Mon"], ["TU", "Tue"], ["WE", "Wed"], ["TH", "Thu"], ["FR", "Fri"], ["SA", "Sat"], ["SU", "Sun"]];
const unit = { daily: ["day", "days"], weekly: ["week", "weeks"], monthly: ["month", "months"] } as const;

/** The weekday of a calendar date: what a weekly rule without days of its own runs on (A08-4). */
export const weekdayOf = (date: string): Weekday => days[(new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7]?.[0] ?? "MO";

/** A rule's time of day ("09:00") written as every other time in the app ("9:00 AM"), so it matches the rule's next date (R05-30). As typed while it is not a time. */
const clock = (time: string) => /^\d{2}:\d{2}/u.test(time) ? formatDateTime(`2000-01-01T${time.slice(0, 5)}:00Z`, { timeStyle: "short" }, "UTC") : time;

/** Human summary of a recurring issue's or an automation's schedule, such as "Every 2 weeks on Mon, Thu at 9:00 AM (Europe/Berlin)". */
export function describeRule(r: { frequency: keyof typeof unit; interval?: number; byDay?: Weekday[]; byMonthDay?: number[]; startDate: string; time: string; timeZone: string }): string {
  const every = (r.interval ?? 1) === 1 ? `Every ${unit[r.frequency][0]}` : `Every ${String(r.interval)} ${unit[r.frequency][1]}`;
  const weekdays = r.byDay?.length ? r.byDay : [weekdayOf(r.startDate)];
  const monthDays = r.byMonthDay?.length ? r.byMonthDay : [Number(r.startDate.slice(8))];
  const on = r.frequency === "weekly" ? ` on ${weekdays.map((d) => days.find(([k]) => k === d)?.[1] ?? d).join(", ")}`
    : r.frequency === "monthly" ? ` on day ${monthDays.map((d) => d === -1 ? "last" : String(d)).join(", ")}` : "";
  return `${every}${on} at ${clock(r.time)} (${r.timeZone})`;
}

/** Says whether a typed zone is one the browser knows; an unknown one is refused before it is sent. */
export const zoneProblem = (zone: string) => isTimeZone(zone.trim()) ? "" : "Choose a time zone from the list, such as Europe/Berlin or UTC.";

/** A time zone field that suggests the zones the browser knows and refuses others when its form is sent (P19-022). */
export function ZoneInput(props: Omit<ComponentProps<"input">, "list">) {
  const id = useId();
  const zones = useMemo(() => timeZones(), []);
  return <>
    <input {...props} required maxLength={64} autoComplete="off" spellCheck={false} list={id} />
    <datalist id={id}>{zones.map((zone) => <option key={zone} value={zone} />)}</datalist>
  </>;
}

import { useSyncExternalStore } from "react";
import { readPreference, writePreference } from "./prefs.ts";

/**
 * Display time zone (ADR 0095). The server stores and sends instants in UTC; every date-time the
 * web app shows goes through this module, in the account's chosen IANA zone or, when it has none,
 * the device's own zone. Calendar dates (YYYY-MM-DD: due and start dates, date custom fields) have
 * no zone and are formatted in UTC so they never move to the previous or next day.
 */

/**
 * Zones that browsers (CLDR) still list and report under an old name, with their current IANA names (A02-3): people
 * search for "Kolkata" or "Kyiv", not "Calcutta" or "Kiev". Both names stay valid zones.
 */
const renamed: Record<string, string> = {
  "Asia/Calcutta": "Asia/Kolkata", "Europe/Kiev": "Europe/Kyiv", "Asia/Saigon": "Asia/Ho_Chi_Minh", "Asia/Katmandu": "Asia/Kathmandu",
  "Asia/Rangoon": "Asia/Yangon", "America/Godthab": "America/Nuuk", "Atlantic/Faeroe": "Atlantic/Faroe", "Pacific/Truk": "Pacific/Chuuk",
  "Pacific/Ponape": "Pacific/Pohnpei", "Pacific/Enderbury": "Pacific/Kanton", "Europe/Uzhgorod": "Europe/Kyiv", "Europe/Zaporozhye": "Europe/Kyiv",
  "America/Buenos_Aires": "America/Argentina/Buenos_Aires", "America/Indianapolis": "America/Indiana/Indianapolis", "America/Louisville": "America/Kentucky/Louisville",
};

/** A zone's current IANA name, when the browser knows it by that name too. */
export const currentZone = (zone: string): string => {
  const next = renamed[zone];
  return next && isTimeZone(next) ? next : zone;
};

/** What people call a zone's time, for the zone of most who say it; IANA names have none of these (P01-022). */
const abbreviations: Record<string, string> = {
  "America/New_York": "EST EDT ET Eastern", "America/Chicago": "CST CDT CT Central", "America/Denver": "MST MDT MT Mountain", "America/Phoenix": "MST Arizona",
  "America/Los_Angeles": "PST PDT PT Pacific", "America/Anchorage": "AKST AKDT", "Pacific/Honolulu": "HST Hawaii", "America/Halifax": "AST ADT Atlantic",
  "America/St_Johns": "NST NDT Newfoundland", "America/Sao_Paulo": "BRT", "America/Argentina/Buenos_Aires": "ART", "UTC": "GMT Z Zulu", "Europe/London": "GMT BST",
  "Europe/Dublin": "GMT IST", "Europe/Lisbon": "WET WEST", "Europe/Paris": "CET CEST", "Europe/Berlin": "CET CEST", "Europe/Madrid": "CET CEST", "Europe/Rome": "CET CEST",
  "Europe/Warsaw": "CET CEST", "Europe/Athens": "EET EEST", "Europe/Helsinki": "EET EEST", "Europe/Kyiv": "EET EEST", "Europe/Moscow": "MSK", "Europe/Istanbul": "TRT",
  "Africa/Johannesburg": "SAST", "Africa/Lagos": "WAT", "Africa/Nairobi": "EAT", "Asia/Jerusalem": "IST IDT", "Asia/Dubai": "GST", "Asia/Karachi": "PKT", "Asia/Kolkata": "IST India",
  "Asia/Jakarta": "WIB", "Asia/Shanghai": "CST China", "Asia/Hong_Kong": "HKT", "Asia/Singapore": "SGT", "Asia/Manila": "PHT", "Asia/Seoul": "KST", "Asia/Tokyo": "JST",
  "Australia/Perth": "AWST", "Australia/Adelaide": "ACST ACDT", "Australia/Sydney": "AEST AEDT", "Australia/Brisbane": "AEST", "Pacific/Auckland": "NZST NZDT",
};

/** Other names a zone is searched by: its old IANA names and the usual abbreviations. */
export const zoneAliases = (zone: string): string[] => [...Object.keys(renamed).filter((old) => renamed[old] === zone), ...abbreviations[zone]?.split(" ") ?? []];

/** The device's system time zone, e.g. Europe/Berlin (by its current name). */
export const deviceTimeZone = (): string => currentZone(Intl.DateTimeFormat().resolvedOptions().timeZone);

/** True when the browser knows `zone` as an IANA time zone. */
export function isTimeZone(zone: string): boolean {
  if (!zone) return false;
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

const cached = readPreference("timeZone");
// The account's zone; null means the device's. Starts with this device's cached copy so the first
// render after a reload already uses it, before /me/preferences answers.
let preferred: string | null = cached && isTimeZone(cached) ? cached : null;
const listeners = new Set<() => void>();

/** The zone date-times are shown in now. */
export const timeZone = (): string => preferred ?? deviceTimeZone();

/** The account's chosen zone, or null for the device's. */
export const preferredTimeZone = (): string | null => preferred;

/** Applies the account's preference at once and keeps it on this device for the next load. */
export function setTimeZonePreference(zone: string | null | undefined) {
  const next = zone && isTimeZone(zone) ? zone : null;
  writePreference("timeZone", next ?? undefined);
  if (next === preferred) return;
  preferred = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The zone in effect; the component re-renders when the preference changes. */
export const useTimeZone = (): string => useSyncExternalStore(subscribe, timeZone, timeZone);

/** Every IANA zone the browser knows, by its current name, with UTC, sorted. */
export function timeZones(): string[] {
  const zones = new Set((typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : []).map(currentZone));
  zones.add("UTC");
  zones.add(deviceTimeZone());
  return [...zones].sort();
}

/** "America/New York (GMT-5)" for a picker; the offset is the zone's current one. */
export function zoneLabel(zone: string, at = new Date()): string {
  const offset = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "shortOffset" })
    .formatToParts(at).find((part) => part.type === "timeZoneName")?.value;
  const name = zone.replaceAll("_", " ");
  return offset ? `${name} (${offset})` : name;
}

type Instant = string | number | Date;
const instant = (value: Instant) => value instanceof Date ? value : new Date(value);

const formatters = new Map<string, Intl.DateTimeFormat>();
/** One formatter for each way of writing: making one takes a browser about as long as writing a hundred dates, and a list writes three a row. */
function formatter(options: Intl.DateTimeFormatOptions, locale?: string): Intl.DateTimeFormat {
  const key = JSON.stringify([locale, options]);
  let made = formatters.get(key);
  if (!made) formatters.set(key, made = new Intl.DateTimeFormat(locale, options));
  return made;
}
const written = (at: Date, options: Intl.DateTimeFormatOptions) => Number.isNaN(at.getTime()) ? "Invalid Date" : formatter(options).format(at);

/** Date and time of an instant in the display zone, e.g. "Dec 14, 2026, 1:55 AM". */
export function formatDateTime(value: Instant, options: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" }, zone = timeZone()): string {
  return written(instant(value), { ...options, timeZone: zone });
}

/** Date of an instant in the display zone, e.g. "Dec 14, 2026". */
export function formatDate(value: Instant, options: Intl.DateTimeFormatOptions = { dateStyle: "medium" }, zone = timeZone()): string {
  return written(instant(value), { ...options, timeZone: zone });
}

/** A calendar date (YYYY-MM-DD) as is: formatted in UTC, so no zone moves it to another day. */
export function formatDay(day: string, options: Intl.DateTimeFormatOptions = { dateStyle: "medium" }): string {
  const date = new Date(`${day}T00:00:00Z`);
  // Not a date (a typed five-digit year, A04-1): shown as typed rather than "Invalid Date".
  return Number.isNaN(date.getTime()) ? day : written(date, { ...options, timeZone: "UTC" });
}

/** Two calendar dates as one short range ("Dec 14 – 20, 2026"), in UTC like `formatDay`; shown as typed when either is not a date. */
export function formatDayRange(from: string, to: string, options: Intl.DateTimeFormatOptions): string {
  const a = new Date(`${from}T00:00:00Z`);
  const b = new Date(`${to}T00:00:00Z`);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime()) || b < a) return `${from} – ${to}`;
  return formatter({ ...options, timeZone: "UTC" }).formatRange(a, b);
}

type Wall = { year: number; month: number; day: number; hour: number; minute: number; second: number };

function wall(at: Date, zone: string): Wall {
  const parts = formatter({
    timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
  }, "en-US").formatToParts(at);
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour"), minute: get("minute"), second: get("second") };
}

const pad = (value: number, length = 2) => String(value).padStart(length, "0");
const dayOf = (w: Wall) => `${pad(w.year, 4)}-${pad(w.month)}-${pad(w.day)}`;

/** The calendar date (YYYY-MM-DD) of an instant in the display zone. */
export const dayIn = (value: Instant, zone = timeZone()): string => dayOf(wall(instant(value), zone));

/** Today's calendar date (YYYY-MM-DD) in the display zone. */
export const today = (zone = timeZone(), now = new Date()): string => dayIn(now, zone);

/** An instant as briefly as a list row needs: the time today ("6:52 PM"), else the day ("Dec 19", "Dec 19, 2025" in another year). */
export function formatWhen(value: Instant, zone = timeZone(), now = new Date()): string {
  const day = dayIn(value, zone);
  if (day === today(zone, now)) return formatDateTime(value, { timeStyle: "short" }, zone);
  return formatDay(day, { month: "short", day: "numeric", ...(day.slice(0, 4) !== today(zone, now).slice(0, 4) && { year: "numeric" }) });
}

/** Milliseconds the zone is ahead of UTC at that instant. */
function offset(at: number, zone: string): number {
  const w = wall(new Date(at), zone);
  return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second) - Math.floor(at / 1000) * 1000;
}

/** An instant as the value of a datetime-local input ("YYYY-MM-DDTHH:mm") in the display zone. */
export function toZonedInput(value: Instant, zone = timeZone()): string {
  const w = wall(instant(value), zone);
  return `${dayOf(w)}T${pad(w.hour)}:${pad(w.minute)}`;
}

/**
 * An instant in a zone it belongs to (a recurring rule's), named, followed by the same instant in the display zone when
 * that reads differently (QA A08-5): "Dec 16, 2026, 8:00 AM Europe/Berlin (Dec 16, 2026, 1:00 AM America/Chicago)".
 */
export function formatDateTimeIn(value: Instant, zone: string, display = timeZone()): string {
  const own = formatDateTime(value, undefined, zone);
  const shown = formatDateTime(value, undefined, display);
  return own === shown ? `${own} ${zone}` : `${own} ${zone} (${shown} ${display})`;
}

/**
 * The instant a datetime-local value ("YYYY-MM-DDTHH:mm") names in the display zone, as an ISO
 * string; undefined for an empty or malformed value. A time skipped by a DST change moves forward
 * (ADR 0095): it is read with the offset in force before the change, east or west of UTC (A02-2).
 * A time that occurs twice (the clocks go back) is the first of the two.
 */
export function fromZonedInput(local: string, zone = timeZone()): string | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(local);
  if (!match) return undefined;
  const [year, month, day, hour, minute, second] = match.slice(1).map((part) => part ? Number(part) : 0) as [number, number, number, number, number, number];
  const guess = Date.UTC(year, month - 1, day, hour, minute, second);
  // The offsets a day either side cover any one change; a candidate is right when it shows the typed wall time.
  const before = offset(guess - 86_400_000, zone);
  const after = offset(guess + 86_400_000, zone);
  const fits = [guess - before, guess - after].filter((at) => offset(at, zone) === guess - at).sort((a, b) => a - b);
  return new Date(fits[0] ?? guess - before).toISOString();
}

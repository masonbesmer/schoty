import { parseDate } from "./ux/forgiving.ts";

const pad = (value: number) => String(value).padStart(2, "0");

/** A time of day as people type it ("14:30", "9", "9.05", "3pm", "3:30 pm", "noon", "midnight") as "HH:MM", or nothing. */
export function parseTime(text: string): string | undefined {
  const typed = text.trim().toLowerCase().replace(/\s+/gu, " ");
  if (typed === "noon") return "12:00";
  if (typed === "midnight") return "00:00";
  const match = /^(\d{1,2})(?:[:.h](\d{2}))? ?(am|pm|a|p)?$/u.exec(typed);
  if (!match) return undefined;
  let hour = Number(match[1]);
  const minute = Number(match[2] ?? "0");
  const half = match[3]?.[0];
  if (half) {
    if (hour < 1 || hour > 12) return undefined;
    if (half === "p" && hour !== 12) hour += 12;
    if (half === "a" && hour === 12) hour = 0;
  }
  return hour > 23 || minute > 59 ? undefined : `${pad(hour)}:${pad(minute)}`;
}

/**
 * A date and a time typed in one field (Laws of UX: Postel's law), as "YYYY-MM-DDTHH:MM", or nothing: the date in any form
 * `parseDate` reads, then the time ("tomorrow 9:00", "2027-03-01 14:30", "fri at 3pm", "2027-03-01T14:30"). A date alone is
 * taken at midnight, which the field then shows, so nothing is assumed out of sight.
 */
export function parseDateTime(text: string, today: string): string | undefined {
  const typed = text.trim().replace(/^(\d{4}-\d{2}-\d{2})T/u, "$1 ");
  if (!typed) return undefined;
  const words = typed.split(/\s+/u);
  for (const count of [2, 1]) {
    if (words.length <= count) continue;
    const time = parseTime(words.slice(-count).join(" "));
    const day = time && parseDate(words.slice(0, -count).join(" ").replace(/\s+at$/iu, ""), today);
    if (time && day) return `${day}T${time}`;
  }
  const day = parseDate(typed, today);
  return day ? `${day}T00:00` : undefined;
}

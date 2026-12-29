import { parseDate } from "../ux/forgiving.ts";

/**
 * A date and time as people type it, as the YYYY-MM-DDTHH:mm a date-time input holds (Laws of UX: Postel's law): "2026-12-31 17:00",
 * "2026-12-31T17:00", "12/31 5:30 pm", "yesterday" (midnight), "today 17:00". The day part is read by `parseDate`, so every form
 * it knows works. Undefined when it cannot be understood. `today` is the calendar day words like "tomorrow" count from.
 */
export function zonedInput(text: string, today = new Date().toISOString().slice(0, 10)): string | undefined {
  const typed = text.trim().replace(/\s+/gu, " ");
  const at = /^(.*?)(?:[T ](\d{1,2})[:.](\d{2})(?: ?([ap])\.?m\.?)?)?$/iu.exec(typed);
  if (!at) return undefined;
  const [, dayText = "", hourText, minuteText, half] = at;
  const day = parseDate(dayText, today);
  if (!day) return undefined;
  let hour = hourText === undefined ? 0 : Number(hourText);
  const minute = minuteText === undefined ? 0 : Number(minuteText);
  if (half) {
    if (hour < 1 || hour > 12) return undefined;
    hour = (hour % 12) + (half.toLowerCase() === "p" ? 12 : 0);
  }
  if (hour > 23 || minute > 59) return undefined;
  return `${day}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

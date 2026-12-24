import { dayList, daysBetween, weekStart, type Range, type Zoom } from "./dates.ts";
import { formatDay } from "./time.ts";

/** The zoom a range was made with (`timelineRange`, `calendarRange`), read back from its length. */
export function zoomOf({ from, to }: Range): Zoom {
  const days = daysBetween(from, to) + 1;
  return days <= 7 ? "week" : days <= 42 ? "month" : "quarter";
}

/** One label of the timeline's axis: `text` in a box at `left`, `width` wide (none: as wide as its text), centred in it when `centred`. */
export type Tick = { day: string; text: string; left: number; width?: number; centred: boolean; today: boolean };

/** The narrowest day whose number still fits in it, in pixels: from here on every day is labelled. */
const EVERY_DAY = 18;
/** The narrowest week that holds a day with its month ("Nov 30") and one without. */
const MONTH_AND_DAY = 38;
/** Room a label needs at 11px, with a little air after it (the axis has no other way to know before it is drawn). */
const room = (text: string) => text.length * 6.2 + 4;

/**
 * The labels under the timeline's days, `px` pixels a day (R05-7). Every day when its number fits, else Mondays, else the
 * months by name. In a period of several months the first label of each month names it ("Nov 2"), so bare numbers never
 * repeat without saying which month they are in. Today is always labelled, over its line: a label it would touch gives way,
 * and hands today the month it named.
 */
export function axisTicks(range: Range, px: number, today: string): Tick[] {
  const days = dayList(range.from, range.to);
  const months = range.from.slice(0, 7) !== range.to.slice(0, 7);
  const every = px >= EVERY_DAY;
  const byMonth = !every && px * 7 < (months ? MONTH_AND_DAY : 20);
  const named = new Set<string>();
  const ticks: (Tick & { names: boolean })[] = [];
  days.forEach((day, at) => {
    if (!every && (byMonth ? !day.endsWith("-01") : day !== weekStart(day))) return;
    const month = day.slice(0, 7);
    const names = byMonth || (months && !named.has(month));
    named.add(month);
    const text = byMonth ? formatDay(day, { month: "short" }) : names ? formatDay(day, { month: "short", day: "numeric" }) : String(Number(day.slice(8)));
    ticks.push({ day, text, left: at * px, ...(every && { width: px }), centred: every, today: day === today, names });
  });
  const at = days.indexOf(today);
  if (every || at < 0) return ticks.map(({ names: _, ...tick }) => tick);

  const width = days.length * px;
  const place = (names: boolean) => {
    const text = names ? formatDay(today, { month: "short", day: "numeric" }) : String(Number(today.slice(8)));
    const size = room(text);
    return { text, width: size, left: Math.max(0, Math.min(width - size, (at + .5) * px - size / 2)) };
  };
  const clear = (box: { left: number; width: number }, tick: Tick) => tick.left + room(tick.text) <= box.left || tick.left >= box.left + box.width;
  let own = place(false);
  if (ticks.some((tick) => tick.names && !clear(own, tick))) own = place(true);
  const kept = ticks.filter((tick) => clear(own, tick)).map(({ names: _, ...tick }) => tick);
  return [...kept, { day: today, ...own, centred: true, today: true }].sort((a, b) => a.day.localeCompare(b.day));
}

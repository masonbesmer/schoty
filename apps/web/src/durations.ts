export const MINUTE = 60_000;
const HOUR = 60 * MINUTE, DAY = 24 * HOUR;
const plural = (count: number, unit: string) => `${String(count)} ${unit}${count === 1 ? "" : "s"}`;

/** How long a status lasted, in Huly's words (ADR 0093): whole days, else hours, else minutes ("21 days", "57 minutes"). */
export function spent(ms: number): string {
  if (ms >= DAY) return plural(Math.floor(ms / DAY), "day");
  if (ms >= HOUR) return plural(Math.floor(ms / HOUR), "hour");
  if (ms >= MINUTE) return plural(Math.floor(ms / MINUTE), "minute");
  return "less than a minute";
}

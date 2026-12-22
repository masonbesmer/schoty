import { counted } from "./naming.ts";

export const MINUTE = 60_000;
const HOUR = 60 * MINUTE, DAY = 24 * HOUR;

/** How long a status lasted, in words (ADR 0093): whole days, else hours, else minutes ("21 days", "57 minutes"). */
export function spent(ms: number): string {
  if (ms >= DAY) return counted(Math.floor(ms / DAY), "day");
  if (ms >= HOUR) return counted(Math.floor(ms / HOUR), "hour");
  if (ms >= MINUTE) return counted(Math.floor(ms / MINUTE), "minute");
  return "less than a minute";
}

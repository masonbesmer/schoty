import type { Area } from "./overlay.ts";

/**
 * Where the "@" list goes beside the line being typed (`line`: its top and bottom), for a list `height` tall: under it
 * when it fits there or there is no less room there than above, else above it. `room` is the height that side has: a taller
 * list is cut to it and scrolls, so the list never covers the line, also on a phone on its side (R03b-10). It keeps `gap`
 * from the line and `edge` from the end of the visible `area`.
 */
export function besideLine(line: { top: number; bottom: number }, height: number, area: Pick<Area, "top" | "bottom">, gap = 4, edge = 8): { under: boolean; room: number } {
  const below = area.bottom - edge - (line.bottom + gap), above = line.top - gap - (area.top + edge);
  const under = height <= below || below >= above;
  return { under, room: Math.max(0, under ? below : above) };
}

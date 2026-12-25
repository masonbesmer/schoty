/** Dashboard widget placement on the server's 12-column grid (ADR 0050). */
export type Box = { x: number; y: number; w: number; h: number };
export const COLUMNS = 12;
const MAX_Y = 999;
const MAX_H = 12;

const inBounds = (b: Box) => b.x >= 0 && b.w >= 1 && b.x + b.w <= COLUMNS && b.y >= 0 && b.y <= MAX_Y && b.h >= 1 && b.h <= MAX_H;
const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Whether `box` can take the place of the widget at `index` (-1 for a new one). */
export function fits(boxes: Box[], index: number, box: Box): boolean {
  return inBounds(box) && boxes.every((other, at) => at === index || !overlaps(other, box));
}

/** The first free place, row by row, for a new widget of the given size. */
export function freeSpot(boxes: Box[], w: number, h: number): Box | undefined {
  for (let y = 0; y <= MAX_Y; y++) {
    for (let x = 0; x + w <= COLUMNS; x++) if (fits(boxes, -1, { x, y, w, h })) return { x, y, w, h };
  }
  return undefined;
}

/** Moves or resizes the widget at `index` by the given deltas; undefined when the result would not fit. */
export function adjust<T extends Box>(boxes: T[], index: number, delta: Partial<Box>): T[] | undefined {
  const box = boxes[index];
  if (!box) return undefined;
  const next = { ...box, x: box.x + (delta.x ?? 0), y: box.y + (delta.y ?? 0), w: box.w + (delta.w ?? 0), h: box.h + (delta.h ?? 0) };
  return fits(boxes, index, next) ? boxes.with(index, next) : undefined;
}

/**
 * Where the widget at `index` would land after the given deltas, for the marker shown while it is dragged: the same box as
 * `adjust` gives when that place is free, else the nearest one inside the grid, marked as refused.
 */
export function landing(boxes: Box[], index: number, delta: Partial<Box>): { box: Box; free: boolean } | undefined {
  const box = boxes[index];
  if (!box) return undefined;
  const moved = adjust(boxes, index, delta)?.[index];
  if (moved) return { box: moved, free: true };
  const between = (low: number, value: number, high: number) => Math.min(Math.max(value, low), high);
  const w = between(1, box.w + (delta.w ?? 0), COLUMNS - box.x);
  const h = between(1, box.h + (delta.h ?? 0), MAX_H);
  return { box: { x: between(0, box.x + (delta.x ?? 0), COLUMNS - w), y: between(0, box.y + (delta.y ?? 0), MAX_Y), w, h }, free: false };
}

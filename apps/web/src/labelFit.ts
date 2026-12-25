import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import { placed } from "./keep.tsx";

/** How wide "+n" is, in em of its text: a "+" and digits at weight 500 take at most this much each. */
const CHARACTER = 0.66;

/**
 * How many of a row's labels stand in `room` px, the rest going into "+n" (`total` counts the labels, `widths` are those of
 * the ones the row would show at most). All of them when they fit; none when there is only room for the "+n".
 */
export function fitLabels(widths: number[], total: number, room: number, gap: number, em: number): number {
  let kept = widths.length;
  let used = widths.reduce((sum, width) => sum + width, 0) + gap * Math.max(0, kept - 1);
  const more = (count: number) => count === 0 ? 0 : (String(count).length + 1) * CHARACTER * em;
  // Half a pixel of rounding is not a reason to drop a label.
  while (kept > 0 && used + (total > kept ? gap + more(total - kept) : 0) > room + .5) {
    kept--;
    used -= (widths[kept] ?? 0) + (kept > 0 ? gap : 0);
  }
  return kept;
}

/** How many of the group's chips fit in their line of a row (`.row-sub`), after what stands before them. `total`: as above. */
function measure(group: HTMLElement, total: number): number | undefined {
  const line = group.closest<HTMLElement>(".row-sub");
  const width = line?.clientWidth;
  // Not laid out: what is drawn stays.
  if (!line || !width) return undefined;
  let item: Element = group;
  while (item.parentElement && item.parentElement !== line) item = item.parentElement;
  const size = (element: Element) => element.getBoundingClientRect().width;
  const lineGap = parseFloat(getComputedStyle(line).columnGap) || 0;
  let before = 0, after = 0;
  for (let next = item.previousElementSibling; next; next = next.previousElementSibling) before += size(next) + lineGap;
  for (let next = item.nextElementSibling; next; next = next.nextElementSibling) after += size(next) + lineGap;
  const widths = [...group.querySelectorAll(".label-chip:not(.more)")].map(size);
  const style = getComputedStyle(group);
  const fit = (room: number) => fitLabels(widths, total, room, parseFloat(style.columnGap) || 0, parseFloat(style.fontSize));
  // The fields someone chose to see stand after the labels: they keep their room as long as one label stays.
  return fit(width - before - after) || fit(width - before);
}

/** The label groups on screen, by the line whose width decides what fits. One observer for all: every line is read before any is drawn anew. */
const groups = new Map<Element, () => (() => void) | undefined>();
let watcher: ResizeObserver | undefined;
const changesOf = (lines: Iterable<Element>) => [...lines].flatMap((line) => groups.get(line)?.() ?? []);
// A page made off screen had no widths to go by until now.
placed.add(() => { for (const change of changesOf(groups.keys())) change(); });
const refit = (lines: Iterable<Element>) => {
  const changes = changesOf(lines);
  // Drawn in the same frame, so a label that no longer fits is never seen cut.
  if (changes.length > 0) flushSync(() => { for (const change of changes) change(); });
};

/**
 * How many of a label group's first `limit` chips fit in its row, of `total` labels. Measured before the first paint and again
 * when the row's width changes. The chips that do not fit stay in the document, out of the flow and unseen (`.folded`), so
 * that they can be measured again; "+n" counts and names them.
 */
export function useLabelFit(group: RefObject<HTMLElement | null>, limit: number, total: number, on: boolean): number {
  const [kept, setKept] = useState(limit);
  const read = () => {
    const now = group.current ? measure(group.current, total) : undefined;
    return now === undefined || now === kept ? undefined : () => { setKept(now); };
  };
  const latest = useRef(read);
  // After every draw: what stands before the labels may have changed without the row's width changing.
  useLayoutEffect(() => {
    latest.current = read;
    if (on) read()?.();
  });
  useLayoutEffect(() => {
    const line = group.current?.closest(".row-sub");
    if (!on || !line) return undefined;
    watcher ??= new ResizeObserver((entries) => { refit(entries.map((entry) => entry.target)); });
    if (groups.size === 0 && document.fonts.status !== "loaded") void document.fonts.ready.then(() => { refit([...groups.keys()]); });
    groups.set(line, () => latest.current());
    watcher.observe(line);
    return () => { groups.delete(line); watcher?.unobserve(line); };
  }, [group, on]);
  return Math.min(kept, limit);
}

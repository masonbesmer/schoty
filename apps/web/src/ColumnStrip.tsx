import { useEffect, useRef, useState, type ComponentProps, type RefObject } from "react";
import { StatusIcon } from "@schoty/design-tokens";
import { nearestColumn } from "./swipe.ts";
import { WarningIcon } from "./icons/approvals.tsx";

/** What the strip shows of a column: its name, its card count (once loaded) and its status category's colour. */
export type ColumnHead = { id: string; name: string; total: number | undefined; category: ComponentProps<typeof StatusIcon>["category"] | undefined;
  /** Its cards could not be loaded, so it has no count. */
  failed?: boolean | undefined;
  /** Its work-in-progress limit (ADR 0209): the count reads "3 of 5", and past it the button says it is over. */
  limit?: number | undefined };

/** The board's columns, in order; each is a `section.column` labelled by its `#col-<id>` heading. */
const columnsOf = (area: HTMLElement) => [...area.querySelectorAll<HTMLElement>(":scope > section.column")];
const idOf = (column: HTMLElement | undefined) => column?.getAttribute("aria-labelledby")?.replace(/^col-/u, "");
const columnOf = (area: HTMLElement, id: string) => columnsOf(area).find((column) => idOf(column) === id);
/** Where a column's start rests once snapped: the area's start plus its scroll padding. */
const snapLine = (area: HTMLElement) => area.getBoundingClientRect().left + (parseFloat(getComputedStyle(area).scrollPaddingInlineStart) || 0);
const inView = (area: HTMLElement) => {
  const columns = columnsOf(area);
  const line = snapLine(area);
  return idOf(columns[nearestColumn(columns.map((column) => column.getBoundingClientRect().left - line))]);
};
const motion = (): ScrollBehavior => matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";

/**
 * Brings the page back to the top of the columns when the reader has scrolled down into them. The columns scroll with
 * the page, so the page is as long as the longest column; a column swiped or jumped to starts at its top, never at blank
 * space under a short column's last card.
 */
function toTop(area: HTMLElement, strip: HTMLElement | null, behavior: ScrollBehavior) {
  const under = strip?.getBoundingClientRect().bottom ?? 0;
  const top = area.getBoundingClientRect().top;
  if (top < under) window.scrollBy({ top: top - under, behavior });
}

/**
 * Makes the area as tall as the column in view (board.css clips the others): otherwise the page would be as long as the
 * longest column, and a short one would end in screens of blank page.
 */
function fitHeight(area: HTMLElement, id: string | undefined) {
  const column = id === undefined ? undefined : columnOf(area, id);
  if (!column) { area.style.removeProperty("--lane-block"); return; }
  const style = getComputedStyle(area);
  area.style.setProperty("--lane-block", `${String(column.offsetHeight + parseFloat(style.paddingBlockStart) + parseFloat(style.paddingBlockEnd))}px`);
  // Focus moved to a card below the clip (Alt+arrow into a longer column) scrolled the area down: the page shows it instead.
  if (area.scrollTop !== 0) {
    area.scrollTop = 0;
    if (area.contains(document.activeElement)) document.activeElement?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
}

/**
 * The phone board's column switcher (R2): one button per column, with its name and count, above columns that are swiped
 * one at a time. A button brings its column into view; the button of the column in view is marked current, and follows
 * the swipe. Only the narrow board renders it (Board.tsx), so wider layouts carry no second, hidden copy of the names.
 */
export function ColumnStrip({ board, heads }: { board: RefObject<HTMLDivElement | null>; heads: readonly ColumnHead[] }) {
  const [current, setCurrent] = useState<string>();
  const strip = useRef<HTMLElement>(null);
  // While a button's smooth scroll runs, the columns it passes over are not "current": the strip keeps the chosen one.
  const jumping = useRef(false);
  const shown = current ?? heads[0]?.id;
  // The effect below watches the columns there are: it starts again when one comes or goes (Unmapped, a filter).
  const ids = heads.map((head) => head.id).join(" ");

  useEffect(() => {
    const area = board.current;
    if (!area) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = inView(area);
    const fit = () => { fitHeight(area, settled); };
    // It follows the column in view as its cards load.
    const sizes = new ResizeObserver(fit);
    for (const column of columnsOf(area)) sizes.observe(column);
    fit();
    // The strip follows the swipe as it happens; once the scroll rests, a newly shown column starts at its top, unless
    // focus is in it (a card moved there with the keyboard was scrolled into view on purpose).
    const settle = () => {
      jumping.current = false;
      const id = inView(area);
      setCurrent(id);
      if (id === settled) { fit(); return; }
      settled = id;
      fit();
      if (id === undefined || columnOf(area, id)?.contains(document.activeElement)) return;
      toTop(area, strip.current, motion());
    };
    const scrolled = () => {
      if (!jumping.current) setCurrent(inView(area));
      clearTimeout(timer);
      timer = setTimeout(settle, 120);
    };
    area.addEventListener("scroll", scrolled, { passive: true });
    return () => { area.removeEventListener("scroll", scrolled); clearTimeout(timer); sizes.disconnect(); fitHeight(area, undefined); };
  }, [board, ids]);

  // The current button stays visible in the strip when the strip is wider than the screen.
  useEffect(() => {
    const bar = strip.current;
    const button = bar?.querySelector<HTMLElement>("[aria-current]");
    if (!bar || !button) return;
    const pad = parseFloat(getComputedStyle(bar).paddingInlineStart) || 0;
    if (button.offsetLeft - pad < bar.scrollLeft) bar.scrollTo({ left: button.offsetLeft - pad, behavior: motion() });
    else if (button.offsetLeft + button.offsetWidth + pad > bar.scrollLeft + bar.clientWidth) {
      bar.scrollTo({ left: button.offsetLeft + button.offsetWidth + pad - bar.clientWidth, behavior: motion() });
    }
  }, [shown]);

  function go(id: string) {
    const area = board.current;
    const column = area && columnOf(area, id);
    if (!area || !column) return;
    setCurrent(id);
    const by = column.getBoundingClientRect().left - snapLine(area);
    const behavior = motion();
    if (Math.abs(by) >= 1) {
      jumping.current = true;
      area.scrollTo({ left: area.scrollLeft + by, behavior });
    }
    toTop(area, strip.current, behavior);
  }

  return <nav ref={strip} className="column-strip" aria-label="Columns">
    {heads.map((head) => <button key={head.id} type="button" data-category={head.category} aria-current={head.id === shown ? "true" : undefined}
      onClick={() => { go(head.id); }}>
      {head.category && <StatusIcon category={head.category} />}<span className="column-strip-name">{head.name}</span>{" "}
      {head.total === undefined && head.failed ? <span className="visually-hidden">not loaded</span>
        : <span className="count">{head.total ?? "…"}{head.limit !== undefined && head.total !== undefined && ` of ${String(head.limit)}`}
          {head.total !== undefined && <span className="visually-hidden"> {head.total === 1 && head.limit === undefined ? "card" : "cards"}</span>}</span>}
      {head.limit !== undefined && head.total !== undefined && head.total > head.limit && <span className="column-strip-over"><span className="visually-hidden">, </span>
        <WarningIcon />Over by {head.total - head.limit}</span>}
    </button>)}
  </nav>;
}

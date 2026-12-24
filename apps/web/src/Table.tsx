import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";

/**
 * Marks which edges of a scroll area have more past them (`data-more="start end top bottom"`), so CSS can show it: many
 * systems hide scrollbars until something scrolls. Returns whether the area scrolls at all.
 */
export function useScrollEdges(ref: RefObject<HTMLElement | null>) {
  const [scrolls, setScrolls] = useState(false);
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const measure = () => {
      const past = Math.abs(box.scrollLeft);
      const across = box.scrollWidth - box.clientWidth;
      const down = box.scrollHeight - box.clientHeight;
      box.dataset.more = [past > 1 && "start", across - past > 1 && "end", box.scrollTop > 1 && "top", down - box.scrollTop > 1 && "bottom"].filter(Boolean).join(" ");
      setScrolls(across > 1 || down > 1);
    };
    // The box changes with the page, its content with the data; rows and options that arrive later change neither box at once.
    const size = new ResizeObserver(measure);
    const watch = () => { size.disconnect(); size.observe(box); for (const child of box.children) size.observe(child); measure(); };
    const content = new MutationObserver(watch);
    content.observe(box, { childList: true });
    box.addEventListener("scroll", measure, { passive: true });
    watch();
    return () => { size.disconnect(); content.disconnect(); box.removeEventListener("scroll", measure); };
  }, [ref]);
  return scrolls;
}

/**
 * Puts each column's header text on its cells (`data-label`), for the narrow layout where a row is a card of named values.
 * The first cell is the card's heading and the buttons at the end speak for themselves, so those get none.
 */
function nameCells(box: HTMLElement, actions: boolean) {
  for (const table of box.querySelectorAll("table")) {
    const heads = [...table.querySelectorAll("thead th")].map((head) => head.textContent.trim());
    for (const row of table.tBodies[0]?.rows ?? []) {
      [...row.cells].slice(1, actions ? -1 : undefined).forEach((cell, at) => { if (cell.dataset.label !== heads[at + 1]) cell.dataset.label = heads[at + 1] ?? ""; });
    }
  }
}

/**
 * A table that never widens the page (ADR 0170). It scrolls in its own area, which shows a shaded edge while columns are out
 * of view and, only then, takes focus so the keyboard can scroll it. `actions`: the last column holds the row's buttons and
 * stays in view at the end. `cards`: in an area of 48rem or less (`wide`, for a table of many columns: 58rem) each row stacks as a
 * card of labelled values, its first cell the heading. `label` names the scroll area while it scrolls and, always, the table
 * itself when it has no name of its own; it should not repeat the section's own name.
 */
export function TableScroll({ label, actions = false, cards = false, children }: { label: string; actions?: boolean; cards?: boolean | "wide"; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const scrolls = useScrollEdges(box);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const name = () => {
      for (const table of element.querySelectorAll<HTMLTableElement>(":scope > table")) {
        if (table.dataset.named === undefined && (table.caption || table.hasAttribute("aria-label") || table.hasAttribute("aria-labelledby"))) continue;
        table.dataset.named = "";
        table.setAttribute("aria-label", label);
      }
    };
    name();
    // The table may be drawn after its box (its rows are still loading).
    const drawn = new MutationObserver(name);
    drawn.observe(element, { childList: true });
    return () => { drawn.disconnect(); };
  }, [label]);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element || !cards) return;
    nameCells(element, actions);
    const rows = new MutationObserver(() => { nameCells(element, actions); });
    rows.observe(element, { childList: true, subtree: true });
    const fit = () => { element.toggleAttribute("data-cards", element.clientWidth <= (cards === "wide" ? 58 : 48) * parseFloat(getComputedStyle(document.documentElement).fontSize)); };
    const size = new ResizeObserver(fit);
    size.observe(element);
    fit();
    return () => { rows.disconnect(); size.disconnect(); };
  }, [actions, cards]);
  return <div ref={box} className={`table-scroll${actions ? " with-actions" : ""}${cards ? " as-cards" : ""}`} {...scrolls && { role: "region", "aria-label": label, tabIndex: 0 }}>{children}</div>;
}

import { flushSync } from "react-dom";
import { isAhead } from "./route.ts";
import { shortcutKey } from "./keyboard.ts";

/**
 * The arrow keys, and J, K, H and L, in issue lists and on boards (ADR 0198). Up and Down go from row to row or card to card,
 * Left and Right from lane to lane or through the values of a table row that can be changed in place. They move the
 * browser's own focus between the links and buttons that are there; no roles are added and Tab goes on as it did, so a screen
 * reader's reading keys, which never reach the page, work as before.
 */
export type Way = "up" | "down" | "left" | "right";
const ways: Partial<Record<string, Way>> = { arrowup: "up", arrowdown: "down", arrowleft: "left", arrowright: "right", k: "up", j: "down", h: "left", l: "right" };
export const wayOf = (event: KeyboardEvent): Way | undefined => event.shiftKey ? undefined : ways[shortcutKey(event)];

/** A row of an issue list, of the 2.0 table or of the Epics page. */
const ROW = ".issue-list .issue-row[data-issue], table.issues tr[data-issue], .epic-row";
/** What Up and Down stop at: the rows, a folded group's button (its rows are not there), and what loads more of them. */
const STOP = `${ROW}, .issue-list .issue-group[data-folded] .group-toggle, .issue-list .group-more, [data-load-more]`;
const TITLE = ".row-title > a, .title-cell > a, .epic-title";
const CARD = ".board .card[data-issue]";

const all = (root: ParentNode, selector: string) => [...root.querySelectorAll<HTMLElement>(selector)];
const drawn = (element: Element | null | undefined): element is HTMLElement => element instanceof HTMLElement && element.checkVisibility({ visibilityProperty: true });
const comesAfter = (a: Node, b: Node) => (b.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

/** What `way` leads to from `from` in page order: the item after it or before it. `from` may stand between two items or in one. */
export function beyond(items: readonly HTMLElement[], from: Element, way: "up" | "down"): HTMLElement | undefined {
  const others = items.filter((item) => item !== from && !item.contains(from));
  return way === "down" ? others.find((item) => comesAfter(item, from)) : others.findLast((item) => comesAfter(from, item));
}

type Sides = { top: number; bottom: number };
/** The one of `boxes` whose middle is nearest to that of `from`: the card beside a card is the one at its height. */
export function level(boxes: readonly Sides[], from: Sides): number {
  const middle = (box: Sides) => (box.top + box.bottom) / 2;
  return boxes.reduce((best, box, at) => best < 0 || Math.abs(middle(box) - middle(from)) < Math.abs(middle(boxes[best] ?? box) - middle(from)) ? at : best, -1);
}

function go(control: HTMLElement | null | undefined, item: Element): boolean {
  if (!control) return false;
  control.focus({ preventScroll: true });
  // The whole row or card comes into view, clear of the headers that stay at the top (scroll-padding, lists.css and board.css).
  item.scrollIntoView({ block: "nearest", inline: "nearest" });
  return document.activeElement === control;
}

/** The value of a row that can be changed here: a folded row (lists.css) draws them as text. */
const pressable = (control: HTMLElement) => drawn(control) && getComputedStyle(control).pointerEvents !== "none";
const values = (row: Element) => all(row, `[data-edit], ${TITLE}`).filter((item) => !item.dataset.edit || pressable(item));

/** Which control of a row has the focus, so that the next row gets it on the same one: ticking, or setting a value, row after row. */
function kind(control: Element): string {
  const property = control.closest<HTMLElement>("[data-edit]")?.dataset.edit;
  return property ? `[data-edit="${property}"]` : control.matches(".row-check input") ? ".row-check input" : TITLE;
}

function enter(stop: HTMLElement, wanted = TITLE): boolean {
  if (!stop.matches(ROW)) return go(stop, stop);
  const title = stop.querySelector<HTMLElement>(TITLE);
  if (wanted === TITLE) return go(title, stop);
  // The title first: a value that is not set has its button only while the row has the focus.
  if (!flushSync(() => go(title, stop))) return false;
  const same = stop.querySelector<HTMLElement>(wanted);
  if (same && pressable(same)) go(same, stop);
  return true;
}

/** The first of these in view under the headers, else the first. */
function firstInView(items: HTMLElement[], top: number, bottom: number) {
  return items.find((item) => { const box = item.getBoundingClientRect(); return box.top >= top - 1 && box.top < bottom; }) ?? items[0];
}
const padding = (element: Element) => Number.parseFloat(getComputedStyle(element).scrollPaddingTop) || 0;

function onBoard(board: HTMLElement, target: Element, way: Way, letter: boolean): boolean {
  const lanes = all(board, ".column").map((lane) => all(lane, ".cards > .card[data-issue], [data-load-more]")).filter((lane) => lane.length > 0);
  const into = (item: HTMLElement | undefined) => item !== undefined && go(item.querySelector<HTMLElement>(".card-link") ?? item, item);
  const lane = target.closest(".column");
  if (!lane) {
    // From elsewhere on the page J and K go to the cards; the arrows scroll the page, or the board that has the focus.
    if (!letter || way === "left" || way === "right") return false;
    const box = board.getBoundingClientRect();
    const near = lanes.find(([item]) => (item?.getBoundingClientRect().right ?? 0) > box.left) ?? lanes[0] ?? [];
    return into(firstInView(near, Math.max(box.top, 0) + padding(board), Math.min(box.bottom, innerHeight)));
  }
  const at = lanes.findIndex((items) => items.some((item) => lane.contains(item)));
  if (way === "up" || way === "down") return into(beyond(lanes[at] ?? [], target, way));
  const card = target.closest(CARD);
  const beside = lanes[at + (way === "left" ? -1 : 1)];
  if (!card || at < 0 || !beside) return false;
  const cards = beside.filter((item) => item.matches(CARD));
  return into(cards[level(cards.map((item) => item.getBoundingClientRect()), card.getBoundingClientRect())]);
}

/** The focus is in a list or among the cards: there these letters are keys, not the end of a sentence typed elsewhere. */
export const inItems = (target: EventTarget | null) => target instanceof Element && target.closest(`.issue-list, table.issues, .epic-rows, ${CARD}`) !== null;

/**
 * Follows a key; false when it leads nowhere, and is then left to the browser (an arrow past the last row scrolls the page). The
 * caller sees to it that nobody is typing and that no dialog, menu or popup is open.
 */
export function followKey(event: KeyboardEvent, way: Way): boolean {
  // The page on screen is about to go.
  if (isAhead()) return false;
  const main = document.getElementById("main-content");
  if (!main) return false;
  const target = event.target instanceof Element ? event.target : document.body;
  const letter = event.key.length === 1;
  const board = all(main, ".board").find(drawn);
  if (board) return onBoard(board, target, way, letter);
  const row = target.closest(ROW);
  if (way === "left" || way === "right") return row !== null && go(beyond(values(row), target, way === "left" ? "up" : "down"), row);
  const stops = all(main, STOP).filter(drawn);
  if (!stops.some((stop) => stop.matches(ROW))) return false;
  const inside = inItems(target) || target.closest("[data-load-more]") !== null;
  if (!inside) {
    const start = letter ? firstInView(stops, padding(document.documentElement), innerHeight) : undefined;
    return start !== undefined && enter(start);
  }
  const next = beyond(stops, target, way);
  return next !== undefined && enter(next, row ? kind(target) : TITLE);
}

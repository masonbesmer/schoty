import { isAhead } from "./route.ts";

/**
 * Where keyboard focus goes when an action takes away the control that ran it (docs/06): a dialog closes, a row is deleted,
 * a button is replaced. The browser drops focus on the page body then, and the next Tab starts from the top of the page.
 */
export type Target = Element | string | null | undefined | (() => Element | null | undefined);

/** Everything that takes keyboard focus by itself. */
export const CONTROLS = "a[href], button, input:not([type=hidden]), select, textarea, [tabindex], [contenteditable=true]";
/** How long a focus move watches for its control to go away after an action: refetched rows replace the old ones a little later. */
const WATCH_MS = 3000;
/** How long nothing may have focus while a move waits for its target to be drawn. */
const LOST_MS = 1000;

// The control used last. A press on a button does not focus it in Safari, and a control disabled while its action runs loses
// focus, so document.activeElement alone does not say what started an action.
let used: { control: HTMLElement; at: number } | undefined;
/** The person's last press, or Tab: where it was and when. */
let pressed: { at: number; on: Element | undefined } = { at: 0, on: undefined };
/** When the person last scrolled. */
let scrolled = 0;
/** When the actions now running began. */
const running = new Set<number>();
/** The running move that has a target to look for; only the latest runs. */
let sought: { start: number } | undefined;
if (typeof document !== "undefined") {
  const controlAt = (event: Event) => event.target instanceof Element ? event.target.closest<HTMLElement>(CONTROLS) : null;
  document.addEventListener("focusin", (event) => { const control = controlAt(event); if (control) used = { control, at: -Infinity }; }, true);
  // A press on nothing leaves whatever was used before.
  document.addEventListener("click", (event) => { const control = controlAt(event); used = control ? { control, at: performance.now() } : undefined; }, true);
  document.addEventListener("pointerdown", (event) => { pressed = { at: performance.now(), on: event.target instanceof Element ? event.target : undefined }; }, true);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Tab") pressed = { at: performance.now(), on: undefined };
    // With Alt the arrows move a card or row, which the page follows.
    if (!event.altKey && ["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown"].includes(event.key)) scrolled = performance.now();
  }, true);
  for (const type of ["wheel", "touchmove"]) document.addEventListener(type, () => { scrolled = performance.now(); }, { capture: true, passive: true });
}

/** Marks an action as running, so that a focus move at its end knows what the person did meanwhile. Returns its end. */
export function actionRuns(since: number): () => void {
  running.add(since);
  return () => { running.delete(since); };
}
/** When the action that now moves focus began: the last one started of those running, else this moment. */
const actionBegan = () => running.size > 0 ? Math.max(...running) : performance.now();
/** The person pressed somewhere else since. A second press on the control that started it (a double click) is no going elsewhere. */
const wentOn = (began: number, from: Element | undefined) => pressed.at > began && !(pressed.on && from?.contains(pressed.on));

const active = () => document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : undefined;

/** Nothing has keyboard focus: what had it was removed or disabled. */
export const focusLost = () => { const element = active(); return !element || element.matches(":disabled"); };

/** The control that started the current action: the focused one, else one disabled by the action or pressed a moment ago. */
export function trigger(): HTMLElement | undefined {
  const element = active();
  if (element) return element;
  return used && (used.control.matches(":disabled") || performance.now() - used.at < 500) ? used.control : undefined;
}

/** Focuses `target` if it is on the page and can take focus. A heading or region is made focusable first. */
export function focusOn(target: Target, options?: FocusOptions): boolean {
  const element = typeof target === "function" ? target() : typeof target === "string" ? document.getElementById(target) : target;
  if (!(element instanceof HTMLElement) || !element.isConnected) return false;
  if (!element.matches(CONTROLS)) element.tabIndex = -1;
  element.focus(options);
  return document.activeElement === element;
}

/** The heading of the page shown in the workspace: none while that page is the one being left (`isAhead`). */
export const pageHeading = () => isAhead() ? null : document.querySelector("#main-content h1");

/** What a control sits in, nearest first: read before the control goes, since a removed one has no ancestors left. */
export function around(element: Element | undefined): Element[] {
  const path: Element[] = [];
  for (let at = element?.parentElement; at && at !== document.body; at = at.parentElement) path.push(at);
  return path;
}

/** The last resort: the heading of the nearest part that is still there, else the page's heading, else the main content. */
function fallBack(path: Element[]) {
  const modal = [...document.querySelectorAll("dialog:modal")].at(-1);
  const inside = path.filter((part) => part.isConnected && (!modal || modal.contains(part)) && part.matches("section, article, aside, dialog, [role=region], [role=dialog]"));
  const parts = [...inside, ...(modal ? [modal] : [document.getElementById("main-content"), document.querySelector("main")])];
  // Nothing scrolls: a person using a mouse keeps the place they were reading.
  if (parts.some((part) => focusOn(part?.querySelector("h1, h2, h3, h4, h5"), { preventScroll: true }))) return;
  parts.some((part) => focusOn(part, { preventScroll: true }));
}

/**
 * Moves focus after an action that removes, hides or disables the control that ran it: to the first of `targets` that is
 * on the page (the next row, the group's heading, the button that opened a panel), waiting a moment for refetched parts to
 * appear, and else to the nearest heading. Focus that is somewhere useful already stays there. A function target is looked
 * up when it is needed, so it can find a row that is rendered again.
 */
export function focusAfter(...targets: Target[]) {
  const from = trigger();
  // A control disabled by its action has lost focus, or loses it at the next frame. When a fast action enables it again before
  // that, it keeps focus, and focus still has to go where the action sends it.
  settle(targets, from, around(from), { leave: focusLost() });
}

/**
 * For an action whose control may well stay ("Load more"): returns a function that, called once the action is done, moves
 * focus on to `target` when it appears, unless the person has moved it meanwhile.
 */
export function focusNext(target: Target): () => void {
  const from = trigger();
  const path = around(from);
  const began = performance.now();
  return () => { settle([target], from, path, { leave: true, began }); };
}

/**
 * Where focus goes once a page of a list has loaded, from its rows before and after, in page order: the first new row. In a
 * list grouped in the browser the new rows are `spread` over every group, and the first of them may be thousands of pixels
 * above the button; there it is the first new row under what was the last one, else that last row (R02b-17).
 */
export function firstLoaded<T>(before: readonly T[], after: readonly T[]): { row: T | undefined; spread: boolean; count: number } {
  const had = new Set(before);
  const fresh = after.filter((row) => !had.has(row));
  const last = before.at(-1);
  const at = last === undefined ? -1 : after.indexOf(last);
  if (last === undefined || at < 0) return { row: fresh[0], spread: false, count: fresh.length };
  const under = after.slice(at + 1).find((row) => !had.has(row));
  // Nothing new to see (the load failed, or it all went into folded groups): focus stays on the button.
  return fresh.length === 0 ? { row: undefined, spread: false, count: 0 } : { row: under ?? last, spread: fresh[0] !== under, count: fresh.length };
}

/**
 * `focusAfter` for a control recorded earlier with what was `around` it. With `leave`, focus also leaves a control that stays.
 * `since` is when the action began: a move that this action asked for by name comes before one that has nowhere of its own to go.
 * `began` is when the person started what ends here: nothing moves once they pressed elsewhere since, and once they scrolled
 * since, focus moves without scrolling the page back to a place they left.
 */
export function settle(targets: Target[], from: HTMLElement | undefined, path: Element[], { leave = false, since = performance.now() - 200, began = actionBegan() } = {}) {
  const start = performance.now();
  // Looked up again until found. Without any, a short wait is enough: a control that was only disabled gets focus back.
  const seeking = targets.some((target) => typeof target === "function" || typeof target === "string");
  const own = { start };
  if (seeking) sought = own;
  let at: Element | undefined = from;
  let lostAt: number | undefined;
  // Not in a page that is being left: the target is in the one that comes.
  const move = () => !isAhead() && targets.some((target) => focusOn(target, { preventScroll: scrolled > began }));
  const done = () => {
    const now = performance.now();
    // The person pressed somewhere, or a later action moves focus.
    if (wentOn(began, from) || (seeking ? sought !== own : sought && sought.start >= since)) return true;
    if (!focusLost()) {
      lostAt = undefined;
      // Something else took focus.
      if (document.activeElement !== at || now - start > WATCH_MS) return true;
      if (leave && move()) { leave = false; at = active(); }
      return false;
    }
    // What took it is watched too: a page that is still loading may draw its heading again.
    if (move()) { at = active(); return false; }
    lostAt ??= now;
    // An action is running (one a dialog asked about, say): its end decides where focus goes, by name or back to its control,
    // which it enables a moment later.
    if (running.size > 0) { lostAt = now; return false; }
    if (now - lostAt <= (seeking ? LOST_MS : 150)) return false;
    fallBack(path);
    return true;
  };
  const step = () => {
    if (!done()) requestAnimationFrame(step);
    else if (sought === own) sought = undefined;
  };
  requestAnimationFrame(step);
}

/**
 * Shows a part of the page that an action opened or that replaced the one in view (a detail panel under a table): waits
 * for it to be drawn, focuses it (its heading, by id) and brings it into view when it is not already. A person who meanwhile
 * pressed elsewhere or moved focus keeps it; one who scrolled keeps their place, and gets focus only when nothing has it.
 */
export function focusSoon(id: string) {
  const start = performance.now();
  const began = actionBegan();
  const from = trigger();
  const step = () => {
    if (wentOn(began, from)) return;
    // The page still on screen may have a part of this name too: it is the next one's that was asked for.
    const element = isAhead() ? null : document.getElementById(id);
    if (element && scrolled > began) {
      if (focusLost()) focusOn(element, { preventScroll: true });
      return;
    }
    if (element && focusOn(element, { preventScroll: true })) {
      const { top, bottom } = element.getBoundingClientRect();
      // A heading at the bottom edge would leave its section below the fold.
      if (top < 0 || (element.matches(CONTROLS) && element.tabIndex >= 0 ? bottom > innerHeight : top > innerHeight * .6)) {
        element.scrollIntoView({ block: element.tabIndex >= 0 ? "nearest" : "start" });
      }
      return;
    }
    if (performance.now() - start < WATCH_MS) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/**
 * The same control in the next row (else the one before), for an action that removes its own row: pass it to `focusAfter`
 * with the group's heading after it. `row` selects the rows, `control` the control inside one.
 */
export function nextRow(from: Element | undefined, row = "li, tr", control = "button, a[href]"): () => Element | null {
  const own = from?.closest(row);
  const rows = own?.parentElement ? [...own.parentElement.children].filter((item) => item.matches(row)) : [];
  const at = own ? rows.indexOf(own) : -1;
  const order = at < 0 ? [] : [...rows.slice(at + 1), ...rows.slice(0, at).reverse()];
  return () => {
    for (const item of order) {
      const found = item.isConnected ? item.querySelector(control) : null;
      if (found) return found;
    }
    return null;
  };
}
